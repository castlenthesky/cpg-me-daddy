// The Python statement hook (CPG layers phase 2 part L2a, BMO-159; ND-14, controller decisions 220
// and 231) on real trees (the pinned wasm grammar). Expected values come from python.ts's
// `methodBody`/`statement` contract, the L1 design note §1-§2 and CPython's own rules (ast.Constant,
// docstrings, PEP 526 local annotations, PEP 654 except*, PEP 695 lazy type aliases, PEP 634
// irrefutable patterns); positions are counted by hand from each source (0-based rows, columns).
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isWorkspacePath, type WorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import type { Header, StatementShape } from './cfg/types';
import type { SyntaxNode } from './contract';
import { createExtractor } from './extractor';
import { CPYTHON_312, conditionOutcome, pythonAdapter, pythonStatements } from './python';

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
const MAIN = wsPath('main.py');
const REVISION = '5d'.repeat(32);

/** Parses `source` and runs `use` on its root, releasing the tree whatever happens. */
async function onTree<T>(source: string, use: (root: SyntaxNode) => T): Promise<T> {
  const parsed = await service.parse({ key: MAIN, text: source });
  if (!parsed.ok) throw new Error(parsed.error.message);
  try {
    return use(parsed.handle.root);
  } finally {
    parsed.handle.release();
  }
}

/** The `body` block of the first `function_definition` named `name`, in pre-order. */
function bodyOf(root: SyntaxNode, name: string): SyntaxNode {
  const stack = [root];
  for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
    if (node.type === 'function_definition' && node.childForFieldName('name')?.text === name) {
      const body = node.childForFieldName('body');
      if (body !== null) return body;
    }
    stack.push(...node.namedChildren.toReversed());
  }
  throw new Error(`no function ${name}`);
}

const at = (node: SyntaxNode) =>
  `${node.type}@${String(node.startPosition.row)}:${String(node.startPosition.column)}`;

function line(tag: string, header: Header): string {
  const calls = header.calls.map((call) => call.text).join('; ');
  return `${tag} ${at(header.node)} ${header.raises ? 'raises' : 'safe'} [${calls}]`;
}

/** One line per statement-tier node, a body indented under its node; an unread statement as UNREAD. */
function render(nodes: readonly SyntaxNode[], indent: string, out: string[]): void {
  const deeper = `${indent}  `;
  for (const node of nodes) {
    const shape: StatementShape | undefined = pythonStatements.statement(node);
    if (shape === undefined) {
      out.push(`${indent}UNREAD ${at(node)}`);
      continue;
    }
    switch (shape.kind) {
      case 'statement':
        out.push(line(`${indent}${shape.type}`, shape.header));
        break;
      case 'if':
        for (const branch of shape.branches) {
          out.push(`${line(`${indent}if`, branch.header)} truth=${String(branch.truth)}`);
          render(branch.body, deeper, out);
        }
        renderElse(shape.orelse, indent, out);
        break;
      case 'while':
        out.push(`${line(`${indent}while`, shape.header)} truth=${String(shape.truth)}`);
        render(shape.body, deeper, out);
        renderElse(shape.orelse, indent, out);
        break;
      case 'for':
        out.push(line(`${indent}for`, shape.header));
        render(shape.body, deeper, out);
        renderElse(shape.orelse, indent, out);
        break;
      case 'with':
        out.push(line(`${indent}with`, shape.header));
        render(shape.body, deeper, out);
        break;
      case 'try':
        out.push(line(`${indent}try${shape.star ? '*' : ''}`, shape.header));
        render(shape.body, deeper, out);
        for (const handler of shape.handlers) {
          out.push(line(`${indent}except${handler.catchAll ? ' all' : ''}`, handler.header));
          render(handler.body, deeper, out);
        }
        renderElse(shape.orelse, indent, out);
        if (shape.final !== undefined) {
          out.push(line(`${indent}finally`, shape.final.header));
          render(shape.final.body, deeper, out);
        }
        break;
      case 'match':
        out.push(line(`${indent}match`, shape.header));
        for (const c of shape.cases) {
          const truth = c.truth === undefined ? '' : ` truth=${String(c.truth)}`;
          out.push(
            `${line(`${indent}case`, c.header)}${c.irrefutable ? ' irrefutable' : ''}${truth}`,
          );
          render(c.body, deeper, out);
        }
        break;
      default:
        out.push(line(`${indent}${shape.kind}`, shape.header));
    }
  }
}

function renderElse(orelse: readonly SyntaxNode[], indent: string, out: string[]): void {
  if (orelse.length === 0) return;
  out.push(`${indent}else`);
  render(orelse, `${indent}  `, out);
}

/** `f`'s body read by the hook and rendered; `['NO TIER']` when methodBody gives undefined. */
async function shapesOf(source: string, name = 'f'): Promise<string[]> {
  return onTree(source, (root) => {
    const statements = pythonStatements.methodBody(bodyOf(root, name));
    if (statements === undefined) return ['NO TIER'];
    const out: string[] = [];
    render(statements, '', out);
    return out;
  });
}

/** A template's lines after each line's `|`, empty lines dropped. */
function expected(text: string): string[] {
  return text
    .split('\n')
    .map((row) => row.trim())
    .filter((row) => row !== '')
    .map((row) => row.slice(row.indexOf('|') + 1));
}

/** Table rows `a ¦ b ¦ c`, trimmed, empty rows dropped. */
function rows(text: string): string[][] {
  return text
    .split('\n')
    .map((row) => row.trim())
    .filter((row) => row !== '')
    .map((row) => row.split('¦').map((cell) => cell.trim()));
}

describe('statement(): simple statements, raises and calls', () => {
  // Each source is the second statement of `f` (after a `pass`), at 2:4.
  // N2 (decision 350 Q3): `def g(a=d()): h()` was `raises []`, now `[d()]` (CPython evaluates a default
  // when the def runs; h() only when g is called). `class K(B()): x = g()` was `raises []`, now
  // `[B(); g()]` (the bases, then the class body, run when the class statement runs).
  const TABLE = rows(String.raw`
    x = 1                                ¦ assignment expression_statement@2:4 safe []
    x = y = None                         ¦ assignment expression_statement@2:4 safe []
    x = (1)                              ¦ assignment expression_statement@2:4 safe []
    x = "a" "b"                          ¦ assignment expression_statement@2:4 safe []
    x = b""                              ¦ assignment expression_statement@2:4 safe []
    x = ...                              ¦ assignment expression_statement@2:4 safe []
    x = -1                               ¦ assignment expression_statement@2:4 raises []
    x = f"a"                             ¦ assignment expression_statement@2:4 raises []
    x = y                                ¦ assignment expression_statement@2:4 raises []
    a.b = 1                              ¦ assignment expression_statement@2:4 raises []
    a[0] = 1                             ¦ assignment expression_statement@2:4 raises []
    a, b = 1                             ¦ assignment expression_statement@2:4 raises []
    x = y = g()                          ¦ assignment expression_statement@2:4 raises [g()]
    x = a.b = 1                          ¦ assignment expression_statement@2:4 raises []
    (a) = 1                              ¦ assignment expression_statement@2:4 safe []
    (a,) = 1                             ¦ assignment expression_statement@2:4 raises []
    a[g()] = 1                           ¦ assignment expression_statement@2:4 raises [g()]
    x = "a" f"b"                         ¦ assignment expression_statement@2:4 raises []
    x = g() if c else h()                ¦ assignment expression_statement@2:4 raises [g(); h()]
    x = (y := g())                       ¦ assignment expression_statement@2:4 raises [g()]
    x += 1                               ¦ aug_assignment expression_statement@2:4 raises []
    x += g()                             ¦ aug_assignment expression_statement@2:4 raises [g()]
    x: int                               ¦ ann_assignment expression_statement@2:4 safe []
    x: int = 1                           ¦ ann_assignment expression_statement@2:4 safe []
    x: g() = 1                           ¦ ann_assignment expression_statement@2:4 safe []
    x: g() = h()                         ¦ ann_assignment expression_statement@2:4 raises [h()]
    self.x: int                          ¦ ann_assignment expression_statement@2:4 raises []
    "text"                               ¦ expression expression_statement@2:4 safe []
    1                                    ¦ expression expression_statement@2:4 safe []
    None                                 ¦ expression expression_statement@2:4 safe []
    (...)                                ¦ expression expression_statement@2:4 safe []
    f"{g()}"                             ¦ expression expression_statement@2:4 raises [g()]
    g()                                  ¦ expression expression_statement@2:4 raises [g()]
    obj.m(1)                             ¦ expression expression_statement@2:4 raises [obj.m(1)]
    await g(h())                         ¦ expression expression_statement@2:4 raises [g(h()); h()]
    (yield g())                          ¦ expression expression_statement@2:4 raises [g()]
    a and g() or h()                     ¦ expression expression_statement@2:4 raises [g(); h()]
    lambda a=d(): w()                    ¦ expression expression_statement@2:4 raises [d()]
    lambda *, c=e(): w()                 ¦ expression expression_statement@2:4 raises [e()]
    [g(i) for i in h() if k(i)]          ¦ expression expression_statement@2:4 raises [g(i); h(); k(i)]
    {a(): b() for i in m()}              ¦ expression expression_statement@2:4 raises [a(); b(); m()]
    (g(i) for i in h() if k(i))          ¦ expression expression_statement@2:4 raises [h()]
    (g(i) for i in (k(j) for j in m()))  ¦ expression expression_statement@2:4 raises [m()]
    f(g(x) for x in h())                 ¦ expression expression_statement@2:4 raises [f(g(x) for x in h()); h()]
    print >> f, g()                      ¦ expression print_statement@2:4 raises [g()]
    exec "x"                             ¦ expression exec_statement@2:4 raises []
    pass                                 ¦ pass pass_statement@2:4 safe []
    del x, a[g()]                        ¦ delete delete_statement@2:4 raises [g()]
    assert x, g()                        ¦ assert assert_statement@2:4 raises [g()]
    global q                             ¦ global global_statement@2:4 safe []
    nonlocal q                           ¦ nonlocal nonlocal_statement@2:4 safe []
    type T = g()                         ¦ type_alias type_alias_statement@2:4 raises []
    def g(a=d()): h()                    ¦ def function_definition@2:4 raises [d()]
    class K(B()): x = g()                ¦ class class_definition@2:4 raises [B(); g()]
    import os                            ¦ import import_statement@2:4 raises []
    from . import z                      ¦ import import_from_statement@2:4 raises []
    from __future__ import annotations   ¦ import future_import_statement@2:4 raises []
    return                               ¦ return return_statement@2:4 safe []
    return (1)                           ¦ return return_statement@2:4 safe []
    return 1, 2                          ¦ return return_statement@2:4 raises []
    return g()                           ¦ return return_statement@2:4 raises [g()]
    raise E(g()) from h()                ¦ throw raise_statement@2:4 raises [E(g()); g(); h()]
    break                                ¦ break break_statement@2:4 safe []
    continue                             ¦ continue continue_statement@2:4 safe []
  `);

  it.each(TABLE)('%s', async (source, line2) => {
    expect(await shapesOf(`def f():\n    pass\n    ${source ?? ''}\n`)).toEqual([
      'pass pass_statement@1:4 safe []',
      line2,
    ]);
  });

  // N2 (decision 350 Q3): was `raises []` for both. Now the decorator CALLs (keyed at the `decorator`
  // node, as Pass B's) and the calls in a decorator's arguments: CPython evaluates dec(arg()) when
  // the statement runs, and calls a plain @dec on K then; h() runs only when g is called.
  it('reads a decorated def or class as the definition it decorates, with its decorator calls', async () => {
    const source = 'def f():\n    @dec(arg())\n    def g(): h()\n    @dec\n    class K: pass\n';
    expect(await shapesOf(source)).toEqual([
      'def decorated_definition@1:4 raises [@dec(arg()); arg()]',
      'class decorated_definition@3:4 raises [@dec]',
    ]);
  });
});

describe('statement(): a literal condition and its truth', () => {
  // `if <condition>: pass`, the body's only statement.
  const TABLE = rows(String.raw`
    True       ¦ safe ¦ true
    (True)     ¦ safe ¦ true
    ((0))      ¦ safe ¦ false
    1          ¦ safe ¦ true
    0          ¦ safe ¦ false
    00         ¦ safe ¦ false
    0x0        ¦ safe ¦ false
    0xF        ¦ safe ¦ true
    0o7        ¦ safe ¦ true
    0b0        ¦ safe ¦ false
    0_0        ¦ safe ¦ false
    1_0        ¦ safe ¦ true
    1j         ¦ safe ¦ true
    u"a"       ¦ safe ¦ true
    U""        ¦ safe ¦ false
    0j         ¦ safe ¦ false
    0.0        ¦ safe ¦ false
    .5         ¦ safe ¦ true
    0e0        ¦ safe ¦ false
    0.0e5      ¦ safe ¦ false
    1e-400     ¦ safe ¦ false
    0.0j       ¦ safe ¦ false
    1.5j       ¦ safe ¦ true
    ""         ¦ safe ¦ false
    ''         ¦ safe ¦ false
    """"""     ¦ safe ¦ false
    "a"        ¦ safe ¦ true
    "\n"       ¦ safe ¦ true
    r""        ¦ safe ¦ false
    b""        ¦ safe ¦ false
    b"x"       ¦ safe ¦ true
    "" ""      ¦ safe ¦ false
    "" "a"     ¦ safe ¦ true
    None       ¦ safe ¦ false
    False      ¦ safe ¦ false
    ...        ¦ safe ¦ true
    f""        ¦ raises ¦ undefined
    f"a"       ¦ safe ¦ true
    -1         ¦ safe ¦ true
    not 0      ¦ safe ¦ true
    (1, 2)     ¦ safe ¦ true
    x          ¦ raises ¦ undefined
  `);

  it.each(TABLE)('if %s', async (condition, raises, truth) => {
    const shapes = await shapesOf(`def f():\n    if ${condition ?? ''}: pass\n`);
    expect(shapes).toEqual([
      `if if_statement@1:4 ${raises ?? ''} [] truth=${truth ?? ''}`,
      `  pass pass_statement@1:${String(9 + (condition ?? '').length)} safe []`,
    ]);
  });

  // Review round two r6: the with_clause is walked whole, its `as` targets included.
  it('a with evaluates the calls of its as-targets too', async () => {
    expect(await shapesOf('def f():\n    with m() as a[g()]: pass\n')).toEqual([
      'with with_statement@1:4 raises [m(); g()]',
      '  pass pass_statement@1:24 safe []',
    ]);
  });

  // Review round two r1: the spaced spelling alone makes a try star.
  it('except with a space before * is except*', async () => {
    expect(
      await shapesOf('def f():\n    try:\n        pass\n    except *E:\n        pass\n'),
    ).toEqual([
      'try* try_statement@1:4 safe []',
      '  pass pass_statement@2:8 safe []',
      'except except_clause@3:4 raises []',
      '  pass pass_statement@4:8 safe []',
    ]);
  });

  // Review round two r10: a parenthesised group of a union with a wildcard alternative.
  it('case (1 | _) is irrefutable', async () => {
    expect(await shapesOf('def f():\n    match s:\n        case (1 | _): pass\n')).toEqual([
      'match match_statement@1:4 raises []',
      'case case_clause@2:8 raises [] irrefutable',
      '  pass pass_statement@2:22 safe []',
    ]);
  });

  it('a string of only escaped newlines is empty, one with anything else is not', async () => {
    const source = 'def f():\n    if "\\\n": pass\n    while "\\\na": pass\n';
    expect(await shapesOf(source)).toEqual([
      'if if_statement@1:4 safe [] truth=false',
      '  pass pass_statement@2:3 safe []',
      'while while_statement@3:4 safe [] truth=true',
      '  pass pass_statement@4:4 safe []',
    ]);
  });
});

describe('statement(): compound statements', () => {
  it('an if: a branch per elif with its own header, comments dropped, else as the else part', async () => {
    const source = String.raw`def f():
    if g():  # c
        x = 1
        # c2
    elif h(): pass
    elif 0: return
    else:
        y = k()
    if a: pass
`;
    expect(await shapesOf(source)).toEqual(
      expected(`
        |if if_statement@1:4 raises [g()] truth=undefined
        |  assignment expression_statement@2:8 safe []
        |if elif_clause@4:4 raises [h()] truth=undefined
        |  pass pass_statement@4:14 safe []
        |if elif_clause@5:4 safe [] truth=false
        |  return return_statement@5:12 safe []
        |else
        |  assignment expression_statement@7:8 raises [k()]
        |if if_statement@8:4 raises [] truth=undefined
        |  pass pass_statement@8:10 safe []
      `),
    );
  });

  it('while, for (async too) with their else parts, and with (async too)', async () => {
    const source = String.raw`def f():
    while True:
        break
    while 0:
        continue
    else:
        pass
    for a[g()] in h():
        pass
    else:
        x = 1
    async for i in k(): pass
    with m() as n, o(p()): pass
    async with q() as (r, s):
        pass
`;
    expect(await shapesOf(source)).toEqual(
      expected(`
        |while while_statement@1:4 safe [] truth=true
        |  break break_statement@2:8 safe []
        |while while_statement@3:4 safe [] truth=false
        |  continue continue_statement@4:8 safe []
        |else
        |  pass pass_statement@6:8 safe []
        |for for_statement@7:4 raises [g(); h()]
        |  pass pass_statement@8:8 safe []
        |else
        |  assignment expression_statement@10:8 safe []
        |for for_statement@11:4 raises [k()]
        |  pass pass_statement@11:24 safe []
        |with with_statement@12:4 raises [m(); o(p()); p()]
        |  pass pass_statement@12:27 safe []
        |with with_statement@13:4 raises [q()]
        |  pass pass_statement@14:8 safe []
      `),
    );
  });

  // L2b, controller decision 235.1: every except with a value raises (its type test can), `except 1:` too.
  it('try: handlers in order, a bare except catches all, else, finally, and except* (both spellings)', async () => {
    const source = String.raw`def f():
    try:
        g()
    except (A, h()) as e:
        pass
    except E:
        pass
    except:
        pass
    else:
        x = 1
    finally:
        y = 2
    try:
        pass
    finally:
        pass
    try:
        pass
    except* E:
        pass
    except *F:
        pass
    try:
        pass
    except 1:
        pass
`;
    expect(await shapesOf(source)).toEqual(
      expected(`
        |try try_statement@1:4 safe []
        |  expression expression_statement@2:8 raises [g()]
        |except except_clause@3:4 raises [h()]
        |  pass pass_statement@4:8 safe []
        |except except_clause@5:4 raises []
        |  pass pass_statement@6:8 safe []
        |except all except_clause@7:4 safe []
        |  pass pass_statement@8:8 safe []
        |else
        |  assignment expression_statement@10:8 safe []
        |finally finally_clause@11:4 safe []
        |  assignment expression_statement@12:8 safe []
        |try try_statement@13:4 safe []
        |  pass pass_statement@14:8 safe []
        |finally finally_clause@15:4 safe []
        |  pass pass_statement@16:8 safe []
        |try* try_statement@17:4 safe []
        |  pass pass_statement@18:8 safe []
        |except except_clause@19:4 raises []
        |  pass pass_statement@20:8 safe []
        |except except_clause@21:4 raises []
        |  pass pass_statement@22:8 safe []
        |try try_statement@23:4 safe []
        |  pass pass_statement@24:8 safe []
        |except except_clause@25:4 raises []
        |  pass pass_statement@26:8 safe []
      `),
    );
  });

  it('match: the subject, then a case per clause, irrefutable only for an always-matching pattern with no guard', async () => {
    const source = String.raw`def f():
    match g(), h():
        case _:
            pass
        case x: pass
        case a.b: pass
        case (y) as z: pass
        case (y,) as z: pass
        case 1 | _: pass
        case 1 | 2: pass
        case x if k(): pass
        case [x, *_]: pass
        case Point(x=0): pass
        case {"k": v}: pass
        case 1, 2: pass
        case (x): pass
        case x as y: pass
`;
    expect(await shapesOf(source)).toEqual(
      expected(`
        |match match_statement@1:4 raises [g(); h()]
        |case case_clause@2:8 raises [] irrefutable
        |  pass pass_statement@3:12 safe []
        |case case_clause@4:8 raises [] irrefutable
        |  pass pass_statement@4:16 safe []
        |case case_clause@5:8 raises []
        |  pass pass_statement@5:18 safe []
        |case case_clause@6:8 raises [] irrefutable
        |  pass pass_statement@6:23 safe []
        |case case_clause@7:8 raises []
        |  pass pass_statement@7:24 safe []
        |case case_clause@8:8 raises [] irrefutable
        |  pass pass_statement@8:20 safe []
        |case case_clause@9:8 raises []
        |  pass pass_statement@9:20 safe []
        |case case_clause@10:8 raises [k()]
        |  pass pass_statement@10:23 safe []
        |case case_clause@11:8 raises []
        |  pass pass_statement@11:22 safe []
        |case case_clause@12:8 raises []
        |  pass pass_statement@12:25 safe []
        |case case_clause@13:8 raises []
        |  pass pass_statement@13:23 safe []
        |case case_clause@14:8 raises []
        |  pass pass_statement@14:19 safe []
        |case case_clause@15:8 raises [] irrefutable
        |  pass pass_statement@15:18 safe []
        |case case_clause@16:8 raises [] irrefutable
        |  pass pass_statement@16:21 safe []
      `),
    );
  });
});

describe('methodBody(): the docstring, comments and damage', () => {
  // The body's first statement, then `x = 1` at 2:4: what methodBody keeps.
  const DOCSTRINGS = rows(String.raw`
    """doc"""     ¦ dropped
    u"doc"        ¦ dropped
    R"doc"        ¦ dropped
    "a" "b"       ¦ dropped
    ("doc")       ¦ dropped
    f"doc"        ¦ kept
    F"doc"        ¦ kept
    rf"doc"       ¦ kept
    b"doc"        ¦ kept
    Rb"doc"       ¦ kept
    "a" f"b"      ¦ kept
    "doc" + "x"   ¦ kept
    ("a", "b")    ¦ kept
  `);

  it.each(DOCSTRINGS)('first statement %s is %s', async (first, verdict) => {
    const kept = await onTree(`def f():\n    ${first ?? ''}\n    x = 1\n`, (root) =>
      pythonStatements.methodBody(bodyOf(root, 'f'))?.map(at),
    );
    const tail = 'expression_statement@2:4';
    expect(kept).toEqual(verdict === 'kept' ? ['expression_statement@1:4', tail] : [tail]);
  });

  // Review round two r9: a body of only a docstring reads as no statements, not as no tier.
  it('a body of only a docstring has an empty statement list', async () => {
    const kept = await onTree('def f():\n    """doc"""\n', (root) =>
      pythonStatements.methodBody(bodyOf(root, 'f')),
    );
    expect(kept).toEqual([]);
  });

  it('keeps a string that is not the first statement, and drops comments everywhere', async () => {
    const source = 'def f():\n    # lead\n    x = 1  # trail\n    # mid\n    "late"\n    # end\n';
    expect(await shapesOf(source)).toEqual([
      'assignment expression_statement@2:4 safe []',
      'expression expression_statement@4:4 safe []',
    ]);
  });

  it('gives no statement list for a body holding an ERROR or a zero-width node at any depth', async () => {
    const source = [
      'def damaged():',
      '    x = [1,',
      '    y = 2',
      'def missing_block():',
      '    if x:',
      '    y = 1',
      'def no_body():',
      '    g(1',
      '    return 2',
      'def bad_header(a b):',
      '    pass',
      '',
    ].join('\n');
    expect(await shapesOf(source, 'damaged')).toEqual(['NO TIER']);
    expect(await shapesOf(source, 'missing_block')).toEqual(['NO TIER']);
    expect(await shapesOf(source, 'no_body')).toEqual(['NO TIER']);
    expect(await shapesOf(source, 'bad_header')).toEqual(['pass pass_statement@10:4 safe []']);
  });

  it('statement() reads no comment, block or expression', async () => {
    const source = 'def f():\n    # c\n    g()\n';
    const read = await onTree(source, (root) => {
      const fn = root.namedChildren[0];
      const body = bodyOf(root, 'f');
      const comment = fn?.namedChildren.find((child) => child.type === 'comment');
      const call = body.namedChildren[0]?.namedChildren[0];
      return [comment, body, call].map((node) =>
        node === undefined ? 'absent' : pythonStatements.statement(node),
      );
    });
    expect(read).toEqual([undefined, undefined, undefined]);
  });
});

/** Every Header's calls under `nodes`, statement bodies included. */
function headerCalls(nodes: readonly SyntaxNode[], out: SyntaxNode[]): void {
  for (const node of nodes) {
    const shape = pythonStatements.statement(node);
    if (shape === undefined) throw new Error(`unread ${at(node)}`);
    const parts: { header: Header; body: readonly SyntaxNode[] }[] = [];
    switch (shape.kind) {
      case 'if':
        parts.push(...shape.branches, { header: shape.branches[0].header, body: shape.orelse });
        break;
      case 'while':
      case 'for':
        parts.push(shape, { header: shape.header, body: shape.orelse });
        break;
      case 'with':
        parts.push(shape);
        break;
      case 'try':
        parts.push(shape, ...shape.handlers, { header: shape.header, body: shape.orelse });
        if (shape.final !== undefined) parts.push(shape.final);
        break;
      case 'match':
        parts.push({ header: shape.header, body: [] }, ...shape.cases);
        break;
      default:
        parts.push({ header: shape.header, body: [] });
    }
    const seen = new Set<Header>();
    for (const { header, body } of parts) {
      if (!seen.has(header)) out.push(...header.calls);
      seen.add(header);
      headerCalls(body, out);
    }
  }
}

describe('calls against Pass B (decisions 220, 231: every CALL running the body may evaluate, exactly once)', () => {
  // N2 (BMO-196, decision 350 Q3): the def statement runs its default n1() and the class statement its
  // base n3() and its body's n4(), so they are header calls now (were Pass B's not at all, 26 headers'
  // calls); n2() runs only when inner is called, a CALL of the nested region METHOD:f.inner that no
  // statement of f runs.
  it('every CALL of the file is one header call of f, but those no statement of f runs', async () => {
    const source = String.raw`def f(a):
    """doc"""
    x: g1() = h1()
    type T = g2()
    y = [h2(i) for i in h3() if h4(i)]
    z = (g3(i) for i in h5() for j in g4(i) if g5(j))
    w = lambda b=h6(): g6()
    if h7() and h8(): h9()
    elif h10(): pass
    for i in h11(): h12()
    while h13(): break
    with h14() as v: h15()
    try: h16()
    except h17(): h18()
    finally: h19()
    match h20():
        case _ if h21(): h22()
    assert h23(), h24()
    del a[h25()]
    return h26(lambda: g7())
    def inner(q=n1()): n2()
    class K(n3()): n4()
`;
    const { callTexts, passB } = await onTree(source, (root) => {
      const calls: SyntaxNode[] = [];
      headerCalls(pythonStatements.methodBody(bodyOf(root, 'f')) ?? [], calls);
      const outcome = createExtractor().extract({
        path: MAIN,
        grammarId: 'python',
        root,
        revision_id: REVISION,
        lineCount: 22,
      });
      if (outcome.kind !== 'ok') throw new Error(outcome.kind);
      const lines = source.split('\n');
      const textOf = (r: { startRow: number; startColumn: number; endColumn: number }) =>
        (lines[r.startRow] ?? '').slice(r.startColumn, r.endColumn);
      const passBCalls = outcome.file.nodes.filter((node) => node.label === 'CALL');
      return {
        callTexts: calls.map((call) => call.text),
        passB: passBCalls.map((node) => textOf(node.range)),
      };
    });
    expect(new Set(callTexts).size).toBe(callTexts.length);
    expect(callTexts.filter((text) => !passB.includes(text))).toEqual([]);
    expect(passB.filter((text) => !callTexts.includes(text)).toSorted()).toEqual([
      'g1()',
      'g2()',
      'g3(i)',
      'g4(i)',
      'g5(j)',
      'g6()',
      'g7()',
      'n2()',
    ]);
    expect(callTexts.length).toBe(29);
  });
});

// Post-implementation gap tests (SPRINT step 6): each closes a sabotage survivor of the L2a hook. The
// expected values come from CPython and the doc comments, not from the implementation.
describe('sabotage gaps (post-implementation)', () => {
  // Survivor #2: a raw string's backslash is content, so r"\<newline>" is '\\\n' and true.
  it('a raw string holding a backslash-newline is a true condition', async () => {
    expect(await shapesOf('def f():\n    if r"\\\n": pass\n')).toEqual([
      'if if_statement@1:4 safe [] truth=true',
      '  pass pass_statement@2:3 safe []',
    ]);
  });

  // Survivor #13, changed by controller decision 235.1 (L2b): every type test can raise, so a literal
  // value with `as` raises too.
  it('except 1 as e raises: every type test can raise', async () => {
    const source = 'def f():\n    try:\n        pass\n    except 1 as e:\n        pass\n';
    expect(await shapesOf(source)).toEqual([
      'try try_statement@1:4 safe []',
      '  pass pass_statement@2:8 safe []',
      'except except_clause@3:4 raises []',
      '  pass pass_statement@4:8 safe []',
    ]);
  });

  // Survivor #16: an annotated assignment evaluates its target (PEP 526), never its annotation.
  it('an annotated attribute target evaluates its calls, the annotation none', async () => {
    expect(await shapesOf('def f():\n    g().x: k() = h()\n')).toEqual([
      'ann_assignment expression_statement@1:4 raises [g(); h()]',
    ]);
  });

  // Survivor #18: only the doc's patterns are irrefutable; a sequence, class or mapping pattern can
  // fail to match even when what it holds is a capture or `_`.
  it('a sequence, class or mapping pattern is refutable', async () => {
    const source =
      'def f():\n    match s:\n        case [x]: pass\n        case Point(): pass\n' +
      '        case [_]: pass\n        case {**r}: pass\n        case str(x): pass\n';
    expect(await shapesOf(source)).toEqual([
      'match match_statement@1:4 raises []',
      'case case_clause@2:8 raises []',
      '  pass pass_statement@2:18 safe []',
      'case case_clause@3:8 raises []',
      '  pass pass_statement@3:22 safe []',
      'case case_clause@4:8 raises []',
      '  pass pass_statement@4:18 safe []',
      'case case_clause@5:8 raises []',
      '  pass pass_statement@5:20 safe []',
      'case case_clause@6:8 raises []',
      '  pass pass_statement@6:21 safe []',
    ]);
  });

  // Survivor #25: the grammar reads an assignment starting `type(` as a type alias; CPython parses an
  // assignment that calls `type`. No shape states that truthfully, so the statement is unread.
  it('an assignment the grammar misreads as a type alias is unread, a real alias is read', async () => {
    expect(
      await shapesOf('def f():\n    type(x).y = z\n    type(x)[0] = 1\n    type X = int\n'),
    ).toEqual([
      'UNREAD type_alias_statement@1:4',
      'UNREAD type_alias_statement@2:4',
      'type_alias type_alias_statement@3:4 raises []',
    ]);
  });
});

// N2 (BMO-196, controller decision 350): Pass B walks every nested def and class, so decision 235.2's
// one construct gap is gone. Was: one frozen row, 'nested def or class statement' (function_definition,
// class_definition, decorated_definition; BMO-159), naming the calls a nested def or class statement
// runs with no CALL node.
// Loop 13 decision 596 names one again: where a function used as a value is not read.
describe('no construct gap row about calls (decision 350 retires 235.2)', () => {
  it('the python CoverageManifest names one gap, uses, in a frozen list', () => {
    const { gaps } = pythonAdapter.coverage();
    expect(gaps?.map((g) => [g.construct, g.nodeTypes, g.trackingId])).toEqual([
      ['function used as a value', ['identifier', 'attribute'], 'loop 13 decision 596'],
    ]);
    expect(Object.isFrozen(gaps)).toBe(true);
  });
});

// L5b (decision 300): a with's item count, as CPython's ast.With.items counts it (checked with ast.parse:
// reports/L5b-checkpoint.md section 2).
describe("statement(): a with's items", () => {
  it('items is the count of with_item children of the with_clause', async () => {
    const source = `def f():
    with a, b: pass
    with (a, b): pass
    with (a, b,): pass
    with (a as x, b): pass
    with a as x, b as y, c: pass
    with (a, b) as c: pass
    with (a): pass
    with a as (x, y): pass
    with a: pass
    with (a,  # a comment between items
          b): pass
async def g():
    async with a, b: pass
`;
    const counts = await onTree(source, (root) =>
      ['f', 'g'].flatMap((name) =>
        bodyOf(root, name).namedChildren.map((node) => {
          const shape = pythonStatements.statement(node);
          return shape?.kind === 'with' ? shape.items : shape?.kind;
        }),
      ),
    );
    expect(counts).toEqual([2, 2, 2, 2, 3, 1, 1, 1, 1, 2, 2]);
  });

  // round two (review B): an `as` store that can raise after its item's __enter__ (dis: STORE_ATTR,
  // STORE_SUBSCR and UNPACK_SEQUENCE sit inside that item's __exit__ handler range; STORE_FAST cannot raise).
  it('storeRaises: an item whose as target, parentheses removed, is not a bare name', async () => {
    const source = `def f():
    with a as x: pass
    with a as (x): pass
    with (a as x): pass
    with a: pass
    with (a, b) as c: pass
    with a as x.y: pass
    with a as x[0]: pass
    with a as (x, y): pass
    with a as [x]: pass
    with (a as x.y): pass
    with a, b as c.d: pass
    with a as x, b as y: pass
async def g():
    async with a as (x, y): pass
`;
    const raises = await onTree(source, (root) =>
      ['f', 'g'].flatMap((name) =>
        bodyOf(root, name).namedChildren.map((node) => {
          const shape = pythonStatements.statement(node);
          return shape?.kind === 'with' ? shape.storeRaises : shape?.kind;
        }),
      ),
    );
    expect(raises).toEqual([
      false,
      false,
      false,
      false,
      false,
      true,
      true,
      true,
      true,
      true,
      true,
      false,
      true,
    ]);
  });
});

// L5c (decision 302): the one-item parenthesized forms tree-sitter wraps in a one-element tuple or beside
// a comment are that item (CPython 3.12 ast: one withitem). Its `as` store raises as L5b's rule says.
describe('L5c: storeRaises and items of a parenthesized one-item with', () => {
  const source = `def f():
    with (a as x,): pass
    with (a as o.y,): pass
    with (a as (p, q),): pass
    with (a,): pass
    with (a as x  # c
          ): pass
    with (a as o.y  # c
          ): pass
    with (  # c
        a as x[0],
    ): pass
`;

  it('storeRaises: the target inside the tuple or beside the comment', async () => {
    const raises = await onTree(source, (root) =>
      bodyOf(root, 'f').namedChildren.map((node) => {
        const shape = pythonStatements.statement(node);
        return shape?.kind === 'with' ? shape.storeRaises : shape?.kind;
      }),
    );
    expect(raises).toEqual([false, true, true, false, false, true, true]);
  });

  it('items: each is one item', async () => {
    const counts = await onTree(source, (root) =>
      bodyOf(root, 'f').namedChildren.map((node) => {
        const shape = pythonStatements.statement(node);
        return shape?.kind === 'with' ? shape.items : shape?.kind;
      }),
    );
    expect(counts).toEqual([1, 1, 1, 1, 1, 1, 1]);
  });
});

// L5c round two (review B): a backslash continuation beside the item, as a comment.
describe('L5c round two: storeRaises with a line continuation', () => {
  it('sees the target beside a continuation', async () => {
    const source =
      'def f():\n    with (a as o.y \\\n          ): pass\n    with ( \\\n        a as x,): pass\n    with ( \\\n        a as x[0],): pass\n';
    const raises = await onTree(source, (root) =>
      bodyOf(root, 'f').namedChildren.map((node) => {
        const shape = pythonStatements.statement(node);
        return shape?.kind === 'with' ? shape.storeRaises : shape?.kind;
      }),
    );
    expect(raises).toEqual([true, false, true]);
  });
});

/** `def f(): if <condition>: pass`, rendered. */
function ifShapes(condition: string): Promise<string[]> {
  return shapesOf(`def f():\n    if ${condition}: pass\n`);
}

/** The two lines `ifShapes` gives for a condition with these facts. */
function ifExpected(condition: string, raises: string, truth: string): string[] {
  return [
    `if if_statement@1:4 ${raises} [] truth=${truth}`,
    `  pass pass_statement@1:${String(9 + condition.length)} safe []`,
  ];
}

// L5d (decisions 306 and 311, BMO-159): a condition loses an exit exactly when CPython 3.12 loses it at
// optimize 0 AND at optimize 1. Every expected value is CPython's: the condition compiled alone as
// `if (C): a() / else: b()` at both levels (co_lines: an exit is gone when its body line has no
// instruction; raises: the condition left an instruction of its own). reports/L5d-checkpoint.md §2.
describe('L5d: a condition is constant exactly when CPython 3.12 folds it', () => {
  const FOLDED = rows(String.raw`
    not True                ¦ safe ¦ false
    not 0                   ¦ safe ¦ true
    not not 0               ¦ safe ¦ false
    -0                      ¦ safe ¦ false
    +0                      ¦ safe ¦ false
    -1                      ¦ safe ¦ true
    ~-1                     ¦ safe ¦ false
    ~0                      ¦ safe ¦ true
    -0.0                    ¦ safe ¦ false
    not 0j                  ¦ safe ¦ true
    -(1 - 1)                ¦ safe ¦ false
    1 - 1                   ¦ safe ¦ false
    1 + 1                   ¦ safe ¦ true
    2 * 0                   ¦ safe ¦ false
    0 ** 2                  ¦ safe ¦ false
    2 ** 0                  ¦ safe ¦ true
    2 ** 64                 ¦ safe ¦ true
    1 << 0                  ¦ safe ¦ true
    1 << 127                ¦ safe ¦ true
    0 << 1000               ¦ safe ¦ false
    (1 << 63) * (1 << 63)   ¦ safe ¦ true
    6 // 3 - 2              ¦ safe ¦ false
    -7 // 2 + 4             ¦ safe ¦ false
    7 % 7                   ¦ safe ¦ false
    -7 % 3 - 2              ¦ safe ¦ false
    0 & 1                   ¦ safe ¦ false
    1 | 0                   ¦ safe ¦ true
    1 ^ 1                   ¦ safe ¦ false
    (-1 >> 5) + 1           ¦ safe ¦ false
    True + True             ¦ safe ¦ true
    True - True             ¦ safe ¦ false
    7 % -3 + 2              ¦ safe ¦ false
    7 // -2 + 4             ¦ safe ¦ false
    1_000 - 1000            ¦ safe ¦ false
    0B1 - 1                 ¦ safe ¦ false
    0o7 - 7                 ¦ safe ¦ false
    0x10 - 16               ¦ safe ¦ false
    9007199254740993 - 9007199254740992 ¦ safe ¦ true
    (1 << 32) - 1           ¦ safe ¦ true
    (1 << 32) & 1           ¦ safe ¦ false
    (-(1 << 63)) * (1 << 63) ¦ safe ¦ true
    0 * ((1 << 127) + (1 << 127)) ¦ safe ¦ false
    '' * ((1 << 63) - 1)    ¦ safe ¦ false
    '' * -5                 ¦ safe ¦ false
    b'' * -1                ¦ safe ¦ false
    b'a' * 4096             ¦ safe ¦ true
    b'a' * 0                ¦ safe ¦ false
    '' * 5                  ¦ safe ¦ false
    'a' * 0                 ¦ safe ¦ false
    'a' * 3                 ¦ safe ¦ true
    3 * 'a'                 ¦ safe ¦ true
    True * 'a'              ¦ safe ¦ true
    'a' * 4096              ¦ safe ¦ true
    'ab' * 2048             ¦ safe ¦ true
    b'' + b''               ¦ safe ¦ false
    'a' + ''                ¦ safe ¦ true
    '' 'a' * 0              ¦ safe ¦ false
    ()                      ¦ safe ¦ false
    (0,)                    ¦ safe ¦ true
    (1, (2, 3))             ¦ safe ¦ true
    False and x             ¦ safe ¦ false
    x and False             ¦ raises ¦ false
    True or x               ¦ safe ¦ true
    x or True               ¦ raises ¦ true
    not (x and False)       ¦ raises ¦ true
    not (False and x)       ¦ safe ¦ true
    x and ()                ¦ raises ¦ false
    0 and 0                 ¦ safe ¦ false
    1 or 0                  ¦ safe ¦ true
    x and 0 or 0            ¦ raises ¦ false
    (False and x) or False  ¦ safe ¦ false
    0 if x else 0           ¦ raises ¦ false
    1 if x else 2           ¦ raises ¦ true
    0 if True else x        ¦ safe ¦ false
    x if False else 0       ¦ safe ¦ false
    x if (False and y) else 0 ¦ safe ¦ false
    1 if (x and False) else 0 ¦ raises ¦ false
    f'a'                    ¦ safe ¦ true
    f'a' ''                 ¦ safe ¦ true
    F'{{'                   ¦ safe ¦ true
    '' f'a'                 ¦ safe ¦ true
    rf'a'                   ¦ safe ¦ true
    'a' f''                 ¦ safe ¦ true
    __debug__ and False     ¦ safe ¦ false
    __debug__ or True       ¦ safe ¦ true
  `);

  // CPython keeps both exits (at one optimize level at least): refused folds, names, comparisons.
  // Round two: `~True`/`~False` fold with a DeprecationWarning, and under `-W error` (a mode the graph
  // cannot know, as -O) the fold is discarded: dis shows UNARY_INVERT and both bodies (reviewer A #10).
  const KEPT = rows(String.raw`
    2 ** 65                 ¦ raises ¦ undefined
    1 << 128                ¦ raises ¦ undefined
    (1 << 64) * (1 << 64)   ¦ raises ¦ undefined
    0 * (1 << 200)          ¦ raises ¦ undefined
    1 // 0                  ¦ raises ¦ undefined
    1 % 0                   ¦ raises ¦ undefined
    1 << -1                 ¦ raises ¦ undefined
    1 >> -1                 ¦ raises ¦ undefined
    'a' * -1                ¦ raises ¦ undefined
    'a' * 4097              ¦ raises ¦ undefined
    'ab' * 2049             ¦ raises ¦ undefined
    '' * (1 << 70)          ¦ raises ¦ undefined
    'a' + b''               ¦ raises ¦ undefined
    (x,)                    ¦ raises ¦ undefined
    (*(),)                  ¦ raises ¦ undefined
    True and x              ¦ raises ¦ undefined
    x or False              ¦ raises ¦ undefined
    () or x                 ¦ raises ¦ undefined
    x or (y and False)      ¦ raises ¦ undefined
    x if 0 else y           ¦ raises ¦ undefined
    True if x else False    ¦ raises ¦ undefined
    f''                     ¦ raises ¦ undefined
    f'{x}'                  ¦ raises ¦ undefined
    f'' ''                  ¦ raises ¦ undefined
    __debug__               ¦ safe ¦ undefined
    not __debug__           ¦ safe ¦ undefined
    x and __debug__         ¦ raises ¦ undefined
    TYPE_CHECKING           ¦ raises ¦ undefined
    1 < 2                   ¦ raises ¦ undefined
    1 == 1                  ¦ raises ¦ undefined
    1 in ()                 ¦ raises ¦ undefined
    x is None               ¦ raises ¦ undefined
    (x := 0)                ¦ raises ¦ undefined
    lambda: 0               ¦ raises ¦ undefined
    []                      ¦ raises ¦ undefined
    {}                      ¦ raises ¦ undefined
    'ab'[2:]                ¦ raises ¦ undefined
    x and True              ¦ raises ¦ undefined
    not (x or False)        ¦ raises ¦ undefined
    1 << 10 ** 12           ¦ raises ¦ undefined
    9 ** 9 ** 9             ¦ raises ¦ undefined
    1 << (1 << 40)          ¦ raises ¦ undefined
    10 ** 10 ** 9           ¦ raises ¦ undefined
    '' * (1 << 63)          ¦ raises ¦ undefined
    (-(1 << 64)) * (1 << 63) ¦ raises ¦ undefined
    4097 * 'a'              ¦ raises ¦ undefined
    -1 * 'a'                ¦ raises ¦ undefined
    b'a' * 4097             ¦ raises ¦ undefined
    ~1.0                    ¦ raises ¦ undefined
    -'a'                    ¦ raises ¦ undefined
    -None                   ¦ raises ¦ undefined
    +None                   ¦ raises ¦ undefined
    None + 1                ¦ raises ¦ undefined
    None + 0                ¦ raises ¦ undefined
    1 + 'a'                 ¦ raises ¦ undefined
    '' * 2.0                ¦ raises ¦ undefined
    f'a' * 0                ¦ raises ¦ undefined
    f'a' + ''               ¦ raises ¦ undefined
    (f'a',)                 ¦ raises ¦ undefined
    'a' f'{x}'              ¦ raises ¦ undefined
    f'a' f'{x}'             ¦ raises ¦ undefined
    ~True                   ¦ raises ¦ undefined
    ~False                  ¦ raises ¦ undefined
  `);

  // Residuals on the safe side ("when unsure, do not fold"): CPython folds these (both levels, verdict
  // in the comment), but the contract keeps both exits and the raise: a float result, a subscript, tuple
  // arithmetic, a repeated str whose length needs escape decoding, and __debug__ read as both exits.
  const RESIDUAL = rows(String.raw`
    2 ** -1                     ¦ raises ¦ undefined
    0 / 1                       ¦ raises ¦ undefined
    0.0 * 5                     ¦ raises ¦ undefined
    (0,)[0]                     ¦ raises ¦ undefined
    'ab'[0]                     ¦ raises ¦ undefined
    '\n' * 3                    ¦ raises ¦ undefined
    () + ()                     ¦ raises ¦ undefined
    __debug__ and not __debug__ ¦ safe ¦ undefined
  `);
  // CPython: 2 ** -1 T, 0 / 1 F, 0.0 * 5 F, (0,)[0] F, 'ab'[0] T, '\n' * 3 T, () + () F, the last F.

  it.each(FOLDED)('folded: if %s', async (c = '', r = '', t = '') => {
    expect(await ifShapes(c)).toEqual(ifExpected(c, r, t));
  });
  it.each(KEPT)('kept: if %s', async (c = '', r = '', t = '') => {
    expect(await ifShapes(c)).toEqual(ifExpected(c, r, t));
  });
  it.each(RESIDUAL)('residual: if %s', async (c = '', r = '', t = '') => {
    expect(await ifShapes(c)).toEqual(ifExpected(c, r, t));
  });

  it('elif and while read the same outcome', async () => {
    const source = String.raw`def f():
    if x:
        pass
    elif not 1:
        pass
    elif x or (1, 2):
        pass
    while not False:
        pass
    while 1 - 1:
        pass
    while x or True:
        pass
    while __debug__:
        pass
`;
    expect(await shapesOf(source)).toEqual(
      expected(`
        |if if_statement@1:4 raises [] truth=undefined
        |  pass pass_statement@2:8 safe []
        |if elif_clause@3:4 safe [] truth=false
        |  pass pass_statement@4:8 safe []
        |if elif_clause@5:4 raises [] truth=true
        |  pass pass_statement@6:8 safe []
        |while while_statement@7:4 safe [] truth=true
        |  pass pass_statement@8:8 safe []
        |while while_statement@9:4 safe [] truth=false
        |  pass pass_statement@10:8 safe []
        |while while_statement@11:4 raises [] truth=true
        |  pass pass_statement@12:8 safe []
        |while while_statement@13:4 safe [] truth=undefined
        |  pass pass_statement@14:8 safe []
      `),
    );
  });

  // D1: an assert keeps its next edge always (dropped at optimize 1); it is safe only when its test at
  // optimize 0 only ever ends true and evaluates nothing. dis -O0: no LOAD_ASSERTION_ERROR for the safe
  // ones. __debug__ is read as both exits: a safe over-approximation (CPython -O0 never raises there).
  const ASSERTS = rows(String.raw`
    not False     ¦ safe
    (1,)          ¦ safe
    True or x     ¦ safe
    f'a'          ¦ safe
    -1            ¦ safe
    ()            ¦ raises
    False         ¦ raises
    1 - 1         ¦ raises
    x             ¦ raises
    x or True     ¦ raises
    __debug__     ¦ raises
    2 ** 65       ¦ raises
    False, 'm'    ¦ raises
    x, 'm'        ¦ raises
    not False, x  ¦ safe
    True, 'm'     ¦ safe
  `);

  it.each(ASSERTS)('assert %s', async (test, raises) => {
    expect(await shapesOf(`def f():\n    assert ${test ?? ''}\n`)).toEqual([
      `assert assert_statement@1:4 ${raises ?? ''} []`,
    ]);
  });

  // D2: a case guard goes through the same compiler_jump_if. dis -O0 and -O1: the bodies of the first
  // three cases have no instruction (build.test.ts pins the CFG of `case _ if True:` before a later case).
  it('case guards: truth from the guard; a true guard on an irrefutable pattern is irrefutable', async () => {
    const source = String.raw`def f(v):
    match v:
        case 1 if not 1:
            pass
        case 2 if 0 if v else ():
            pass
        case x if x and 0:
            pass
        case 3 if (1,):
            pass
        case _ if __debug__:
            pass
        case _ if v:
            pass
        case _ if v or True:
            pass
        case _ if True:
            pass
`;
    expect(await shapesOf(source)).toEqual(
      expected(`
        |match match_statement@1:4 raises []
        |case case_clause@2:8 raises [] truth=false
        |  pass pass_statement@3:12 safe []
        |case case_clause@4:8 raises [] truth=false
        |  pass pass_statement@5:12 safe []
        |case case_clause@6:8 raises [] truth=false
        |  pass pass_statement@7:12 safe []
        |case case_clause@8:8 raises [] truth=true
        |  pass pass_statement@9:12 safe []
        |case case_clause@10:8 raises []
        |  pass pass_statement@11:12 safe []
        |case case_clause@12:8 raises []
        |  pass pass_statement@13:12 safe []
        |case case_clause@14:8 raises [] irrefutable truth=true
        |  pass pass_statement@15:12 safe []
        |case case_clause@16:8 raises [] irrefutable truth=true
        |  pass pass_statement@17:12 safe []
      `),
    );
  });
});

/** The STAGE B outcome of `if <condition>: pass`'s condition under `rules`. */
const outcomeOf = (condition: string, rules = CPYTHON_312) =>
  onTree(`if ${condition}: pass\n`, (root) => {
    const node = root.namedChildren[0]?.childForFieldName('condition');
    if (node === null || node === undefined) throw new Error('no condition');
    return conditionOutcome(node, rules);
  });

// Round two (reviewer B #11): the limits and the f-string rule are read from the FoldRules passed in, so a
// later per-version row (BMO-160) changes them. Expected values follow the STAGE A and B contract.
describe('L5d: conditionOutcome reads the FoldRules it is given', () => {
  const BOTH = { canTrue: true, canFalse: true, evaluates: true };

  it('maxStrSize', async () => {
    expect(await outcomeOf(`'a' * 3`)).toEqual({
      canTrue: true,
      canFalse: false,
      evaluates: false,
    });
    expect(await outcomeOf(`'a' * 3`, { ...CPYTHON_312, maxStrSize: 2 })).toEqual(BOTH);
  });

  it('maxIntBits', async () => {
    expect(await outcomeOf('2 ** 64')).toEqual({
      canTrue: true,
      canFalse: false,
      evaluates: false,
    });
    expect(await outcomeOf('2 ** 64', { ...CPYTHON_312, maxIntBits: 64 })).toEqual(BOTH);
    expect(await outcomeOf('1 << 63', { ...CPYTHON_312, maxIntBits: 63 })).toEqual(BOTH);
  });

  it('jumpFoldsFString', async () => {
    expect(await outcomeOf(`f'a'`)).toEqual({ canTrue: true, canFalse: false, evaluates: false });
    expect(await outcomeOf(`f'a'`, { ...CPYTHON_312, jumpFoldsFString: false })).toEqual(BOTH);
  });
});

// Sabotage gaps (post-implementation, --post): mutants 18 to 23 survived the frozen tests. Expected values
// are CPython 3.12's at optimize 0 and 1, except the str and bytes concatenation, which CPython rejects
// (SyntaxError) and the contract reads as `undefined`.
describe('L5d: sabotage gaps', () => {
  const GAPS = rows(String.raw`
    -x                      ¦ raises ¦ undefined
    not -x                  ¦ raises ¦ undefined
    0 ** 0                  ¦ safe ¦ true
    (8 >> 1) - 4            ¦ safe ¦ false
    (5 >> 1) - 2            ¦ safe ¦ false
    'a' - 'b'               ¦ raises ¦ undefined
    'a' * 'b'               ¦ raises ¦ undefined
    (not 0) - 1             ¦ safe ¦ false
    (not 1) + 1             ¦ safe ¦ true
    '' b'x'                 ¦ raises ¦ undefined
  `);

  it.each(GAPS)('gap: if %s', async (c = '', r = '', t = '') => {
    expect(await ifShapes(c)).toEqual(ifExpected(c, r, t));
  });
});

// L5e (decision 324): a template string (PEP 750, Python 3.14+) is a string.templatelib.Template,
// true by value whatever its text, and CPython keeps both exits of a condition built from one: dis on
// python:3.14-slim (3.14.10) and python:3.15-slim (3.15.2), at optimize 0 and 1, shows BUILD_TEMPLATE,
// TO_BOOL and both branches for every row here that CPython compiles. A string part whose prefix holds
// `t` or `T` is not a literal: both exits, evaluates; so is a concatenation with any such part. Rows
// CPython rejects (a t-string concatenated with a str or f-string, `ft''`: SyntaxError) take that rule.
describe('L5e: a template string is never a literal', () => {
  const TEMPLATES = rows(String.raw`
    t''                ¦ raises ¦ undefined
    T''                ¦ raises ¦ undefined
    t""                ¦ raises ¦ undefined
    rt''               ¦ raises ¦ undefined
    Rt''               ¦ raises ¦ undefined
    tr''               ¦ raises ¦ undefined
    TR''               ¦ raises ¦ undefined
    t''''''            ¦ raises ¦ undefined
    t'a'               ¦ raises ¦ undefined
    t'{x}'             ¦ raises ¦ undefined
    not t''            ¦ raises ¦ undefined
    not t'a'           ¦ raises ¦ undefined
    t'' and x          ¦ raises ¦ undefined
    x and t''          ¦ raises ¦ undefined
    t'' or x           ¦ raises ¦ undefined
    x or t''           ¦ raises ¦ undefined
    0 or t''           ¦ raises ¦ undefined
    1 and t''          ¦ raises ¦ undefined
    t'' if 1 else 0    ¦ raises ¦ undefined
    (t'',)             ¦ raises ¦ undefined
    t'' t''            ¦ raises ¦ undefined
    t'a' t''           ¦ raises ¦ undefined
    t'' 'a'            ¦ raises ¦ undefined
    '' t''             ¦ raises ¦ undefined
    t'' f''            ¦ raises ¦ undefined
    ft''               ¦ raises ¦ undefined
    t'' f'a'           ¦ raises ¦ undefined
    f'a' t''           ¦ raises ¦ undefined
    ft'a'              ¦ raises ¦ undefined
    T'' f'a'           ¦ raises ¦ undefined
    t'' and 0          ¦ raises ¦ false
    1 if t'' else 1    ¦ raises ¦ true
    t'' if 0 else 1    ¦ safe ¦ true
  `);

  it.each(TEMPLATES)('if %s', async (c = '', r = '', t = '') => {
    expect(await ifShapes(c)).toEqual(ifExpected(c, r, t));
  });

  // The same reading for a statement: BUILD_TEMPLATE runs, so the statement raises.
  const STATEMENTS = rows(String.raw`
    x = t''                              ¦ assignment expression_statement@2:4 raises []
    x = t'a'                             ¦ assignment expression_statement@2:4 raises []
    x = t'' t'a'                         ¦ assignment expression_statement@2:4 raises []
    x = '' t''                           ¦ assignment expression_statement@2:4 raises []
    x = ''                               ¦ assignment expression_statement@2:4 safe []
  `);

  it.each(STATEMENTS)('%s', async (source = '', shape = '') => {
    expect(await shapesOf(`def f():\n    pass\n    ${source}\n`)).toEqual([
      'pass pass_statement@1:4 safe []',
      shape,
    ]);
  });

  // dis -O0: `assert t''` and `assert t'a'` keep LOAD_ASSERTION_ERROR (LOAD_COMMON_CONSTANT) and
  // RAISE_VARARGS after BUILD_TEMPLATE; D1 keeps the raise of a test that evaluates.
  it.each([["t''"], ["t'a'"], ["not t''"]])('assert %s raises', async (test) => {
    expect(await shapesOf(`def f():\n    assert ${test}\n`)).toEqual([
      'assert assert_statement@1:4 raises []',
    ]);
  });

  it('while and a case guard read the same outcome', async () => {
    // dis -O0 and -O1: `while t'':` keeps POP_JUMP_IF_FALSE and JUMP_BACKWARD; the guard keeps both
    // branches.
    const source = String.raw`def f(v):
    while t'':
        pass
    match v:
        case _ if t'':
            pass
`;
    expect(await shapesOf(source)).toEqual(
      expected(`
        |while while_statement@1:4 raises [] truth=undefined
        |  pass pass_statement@2:8 safe []
        |match match_statement@3:4 raises []
        |case case_clause@4:8 raises []
        |  pass pass_statement@5:12 safe []
      `),
    );
  });
});

// L5e (decision 324), the same rule in the docstring reader: python:3.14-slim compiles a first
// statement t'doc' as BUILD_TEMPLATE, POP_TOP, and f.__doc__ is None, so it is a statement, not a
// docstring. A concatenation with a t part (a SyntaxError in CPython) takes the same rule.
describe('L5e: a template string is never a docstring', () => {
  const FIRST = rows(String.raw`
    t"doc"        ¦ kept
    T"doc"        ¦ kept
    rt"doc"       ¦ kept
    Tr"doc"       ¦ kept
    "a" t"b"      ¦ kept
    t"a" "b"      ¦ kept
    "doc"         ¦ dropped
  `);

  it.each(FIRST)('first statement %s is %s', async (first, verdict) => {
    const kept = await onTree(`def f():\n    ${first ?? ''}\n    x = 1\n`, (root) =>
      pythonStatements.methodBody(bodyOf(root, 'f'))?.map(at),
    );
    const tail = 'expression_statement@2:4';
    expect(kept).toEqual(verdict === 'kept' ? ['expression_statement@1:4', tail] : [tail]);
  });
});

/** A fake node: `hasError` only when given, so a fake without the flag stays one. */
function fakeNode(
  type: string,
  start: [number, number],
  end: [number, number],
  children: SyntaxNode[],
  hasError?: boolean,
): SyntaxNode {
  const startIndex = start[0] * 100 + start[1];
  const endIndex = end[0] * 100 + end[1];
  return {
    type,
    startPosition: { row: start[0], column: start[1] },
    endPosition: { row: end[0], column: end[1] },
    startIndex,
    endIndex,
    namedChildren: children,
    childForFieldName: () => null,
    text: type,
    ...(hasError === undefined ? {} : { hasError }),
  };
}

const fakeBody = (hasError?: boolean) =>
  fakeNode('block', [1, 4], [1, 8], [fakeNode('pass_statement', [1, 4], [1, 8], [])], hasError);

describe('L5f: methodBody reads hasError first (decision 327)', () => {
  // Expected values from the L5f spec, R1: `undefined` when `body.hasError === true`, checked first;
  // a body with no hasError, or hasError false, reads as before.
  const isDamagedShape = (node: SyntaxNode): boolean =>
    node.type === 'ERROR' ||
    node.startIndex === node.endIndex ||
    node.namedChildren.some(isDamagedShape);

  it('gives no statement list for a body whose only damage is an anonymous MISSING token', async () => {
    const source = 'def f():\n    for x in (a, b:\n        pass\n';
    const read = await onTree(source, (root) => {
      const body = bodyOf(root, 'f');
      // The shape guard: tree-sitter flags the body, yet it holds no ERROR and no zero-width named
      // node, so only the flag can tell (the missing `)` is an anonymous MISSING).
      expect([body.hasError, isDamagedShape(body)]).toEqual([true, false]);
      return pythonStatements.methodBody(body);
    });
    expect(read).toBeUndefined();
  });

  it('gives no statement list for a fake body with hasError true and no ERROR or zero-width node', () => {
    const body = fakeBody(true);
    expect(isDamagedShape(body)).toBe(false);
    expect(pythonStatements.methodBody(body)).toBeUndefined();
  });

  // Round two (review): "or else isDamaged, as today". A fake with no hasError still loses its tier
  // when it holds an ERROR or a zero-width named node. Guards: today's isDamaged already gives these.
  it('gives no statement list for a fake body without hasError that holds an ERROR child', () => {
    const body = fakeNode(
      'block',
      [1, 4],
      [1, 8],
      [fakeNode('pass_statement', [1, 4], [1, 8], []), fakeNode('ERROR', [1, 8], [1, 9], [])],
    );
    expect('hasError' in body).toBe(false);
    expect(pythonStatements.methodBody(body)).toBeUndefined();
  });

  it('gives no statement list for a fake body without hasError that holds a zero-width named child', () => {
    const body = fakeNode(
      'block',
      [1, 4],
      [1, 8],
      [
        fakeNode(
          'expression_statement',
          [1, 4],
          [1, 8],
          [fakeNode('identifier', [1, 8], [1, 8], [])],
        ),
      ],
    );
    expect('hasError' in body).toBe(false);
    expect(pythonStatements.methodBody(body)).toBeUndefined();
  });

  it('reads a body with hasError false, or with no flag, as before', () => {
    for (const body of [fakeBody(false), fakeBody()]) {
      expect(pythonStatements.methodBody(body)?.map(at)).toEqual(['pass_statement@1:4']);
    }
  });
});
