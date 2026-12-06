// Statement-level reaching definitions (CPG layers phase 2 part L4b.1, U11.4.1; controller decisions 271,
// 274, 275, 277 and 281). Every expected value is derived by hand from dataflow.ts's contract, L4a's
// reader contract (python-flow.ts) and CPython's evaluation order, never from running the analysis.
// Notation: `x: SRC -> RDR`. SRC is `param` or `L<n>`, the node whose header starts on line n (the
// `def` is line 1). RDR is `L<n>` (a node that uses x), `<call>@L<n>` (a call the node on line n
// evaluates, taking x as a bare argument), or `~<call>` (a deferred call: a lambda body's, a
// generator's lazy part's).
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isWorkspacePath, type WorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import type { SyntaxNode } from '../contract';
import { parameterNames, pythonStatements } from '../python';
import { pythonFlow } from '../python-flow';
import { buildMethodCfg } from './build';
import { reachingDefinitions, type ReachingDefinition } from './dataflow';
import type { MethodCfg } from './types';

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

async function withTree<T>(source: string, use: (root: SyntaxNode) => T): Promise<T> {
  const parsed = await service.parse({ key: MAIN, text: source });
  if (!parsed.ok) throw new Error(parsed.error.message);
  try {
    return use(parsed.handle.root);
  } finally {
    parsed.handle.release();
  }
}

function firstOf(root: SyntaxNode, type: string): SyntaxNode {
  const stack = [root];
  for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
    if (node.type === type) return node;
    stack.push(...node.namedChildren.toReversed());
  }
  throw new Error(`no ${type}`);
}

function render(cfg: MethodCfg, item: ReachingDefinition): string {
  const line = (index: number): string => {
    const node = cfg.nodes[index];
    return node !== undefined && 'header' in node
      ? `L${String(node.header.node.startPosition.row + 1)}`
      : `NO-HEADER-${String(index)}`;
  };
  const from = item.from.kind === 'param' ? 'param' : line(item.from.index);
  const to =
    item.to.kind === 'node'
      ? line(item.to.index)
      : item.to.kind === 'call'
        ? `${item.to.call.text}@${line(item.to.index)}`
        : `~${item.to.call.text}`;
  return `${item.variable}: ${from} -> ${to}`;
}

/** The analysis of the source's first function, rendered in its own order. */
async function analyse(source: string): Promise<string[] | undefined> {
  return withTree(source, (root) => {
    const definition = firstOf(root, 'function_definition');
    const body = definition.childForFieldName('body');
    if (body === null) throw new Error('no body');
    const cfg = buildMethodCfg(body, pythonStatements);
    if (cfg === undefined) throw new Error('no CFG');
    const params = parameterNames(definition.childForFieldName('parameters'));
    const result = reachingDefinitions({
      definition,
      body,
      statements: pythonStatements,
      flow: pythonFlow,
      cfg,
      params,
    });
    return result?.map((item) => render(cfg, item));
  });
}

interface Case {
  readonly title: string;
  readonly source: readonly string[];
  readonly expected: readonly string[];
}

function check(cases: readonly Case[]): void {
  it.each(cases.map((c) => [c.title, c] as const))('%s', async (_title, c) => {
    const got = await analyse([...c.source, ''].join('\n'));
    expect(got?.toSorted()).toEqual([...c.expected].toSorted());
  });
}

describe('definitions, uses and calls', () => {
  check([
    {
      title: 'a parameter and a local reach their uses and the calls taking them',
      source: ['def f(a):', '    b = g(a)', '    h(b)', '    return b'],
      expected: [
        'a: param -> L2',
        'a: param -> g(a)@L2',
        'b: L2 -> L3',
        'b: L2 -> h(b)@L3',
        'b: L2 -> L4',
      ],
    },
    {
      title: 'a rebound parameter no longer reaches past its rebinding (stop-list 205)',
      source: ['def f(a):', '    a = g(a)', '    h(a)'],
      expected: ['a: param -> L2', 'a: param -> g(a)@L2', 'a: L2 -> L3', 'a: L2 -> h(a)@L3'],
    },
    {
      title: 'both branches of an if reach the join',
      source: [
        'def f(c):',
        '    if c:',
        '        x = 1',
        '    else:',
        '        x = 2',
        '    use(x)',
      ],
      expected: [
        'c: param -> L2',
        'x: L3 -> L6',
        'x: L5 -> L6',
        'x: L3 -> use(x)@L6',
        'x: L5 -> use(x)@L6',
      ],
    },
    {
      title: 'a loop body reads its own definition (a self edge), and so does the loop test',
      source: ['def f(c):', '    x = 0', '    while c(x):', '        x = x + 1', '    return x'],
      expected: [
        'c: param -> L3',
        'x: L2 -> L3',
        'x: L4 -> L3',
        'x: L2 -> c(x)@L3',
        'x: L4 -> c(x)@L3',
        'x: L2 -> L4',
        'x: L4 -> L4',
        'x: L2 -> L5',
        'x: L4 -> L5',
      ],
    },
    {
      title: 'one def node of two names gives one edge per variable',
      source: ['def f():', '    x, y = 1, 2', '    return x + y'],
      expected: ['x: L2 -> L3', 'y: L2 -> L3'],
    },
    {
      title: 'an import inside the function is a definition',
      source: ['def f():', '    import os', '    return os.sep'],
      expected: ['os: L2 -> L3'],
    },
    {
      title: 'a parameter nothing reads gives nothing',
      source: ['def f(a):', '    pass'],
      expected: [],
    },
  ]);
});

describe('inside one node', () => {
  check([
    {
      title: 'a read after a definite def of the same node is satisfied inside it',
      source: ['def f(g):', '    x = 0', '    g((x := 1), x)', '    return x'],
      expected: ['g: param -> L3', 'x: L3 -> L4'],
    },
    {
      title: 'a read after a def that is not definite still reads the incoming definitions',
      source: ['def f(a, g):', '    x = 0', '    g(a or (x := 1), x)', '    return x'],
      expected: [
        'g: param -> L3',
        'a: param -> L3',
        'x: L2 -> L3',
        'x: L2 -> g(a or (x := 1), x)@L3',
        'x: L2 -> L4',
        'x: L3 -> L4',
      ],
    },
    {
      title: 'an if test with a walrus binds on both edges',
      source: ['def f(g):', '    if (y := g()):', '        use(y)', '    else:', '        use(y)'],
      expected: [
        'g: param -> L2',
        'y: L2 -> L3',
        'y: L2 -> use(y)@L3',
        'y: L2 -> L5',
        'y: L2 -> use(y)@L5',
      ],
    },
  ]);
});

describe('FOR: the entry part and the loop part (decision 281 Q-A)', () => {
  check([
    {
      title:
        'the target binds on true only; exhausted, the loop leaves the earlier def and its own',
      source: ['def f(xs):', '    i = 0', '    for i in xs:', '        pass', '    return i'],
      expected: ['xs: param -> L3', 'i: L2 -> L5', 'i: L3 -> L5'],
    },
    {
      title: 'the iterable is read only from the edges that enter the loop, never the back edge',
      source: ['def f(xs):', '    for x in xs:', '        xs = g(x)', '    return xs'],
      expected: [
        'xs: param -> L2',
        'x: L2 -> L3',
        'x: L2 -> g(x)@L3',
        'xs: param -> L4',
        'xs: L3 -> L4',
      ],
    },
    {
      title: 'a walrus in the iterable is applied once, on entry',
      source: [
        'def f(xs):',
        '    y = 0',
        '    for i in (y := xs):',
        '        pass',
        '    return y',
      ],
      expected: ['xs: param -> L3', 'y: L3 -> L5'],
    },
    {
      title: "the target's reads come from the loop part: the entering def and the back edge",
      source: ['def f(a, xs):', '    k = 0', '    for a[k] in xs:', '        k = k + 1'],
      expected: [
        'xs: param -> L3',
        'a: param -> L3',
        'k: L2 -> L3',
        'k: L4 -> L3',
        'k: L2 -> L4',
        'k: L4 -> L4',
      ],
    },
    {
      title:
        "the FOR's exception edge carries the entry's walrus, which replaced the old def first",
      source: [
        'def f(g):',
        '    y = 0',
        '    try:',
        '        for i in ((y := 1), g()):',
        '            pass',
        '    except E:',
        '        use(y)',
      ],
      expected: ['g: param -> L4', 'y: L4 -> L7', 'y: L4 -> use(y)@L7'],
    },
  ]);
});

describe('the exception edge (decisions 274, 275 and 281)', () => {
  check([
    {
      title: 'y, obj.a = 1, 2: the old y is replaced before the first raise (the obj load)',
      source: [
        'def f(obj):',
        '    y = 0',
        '    try:',
        '        y, obj.a = 1, 2',
        '    except E:',
        '        use(y)',
      ],
      expected: ['obj: param -> L4', 'y: L4 -> L6', 'y: L4 -> use(y)@L6'],
    },
    {
      title:
        'y, obj.a = z, 2 with z a parameter: loading a bound local cannot raise (decision 282)',
      source: [
        'def f(obj, z):',
        '    y = 0',
        '    try:',
        '        y, obj.a = z, 2',
        '    except E:',
        '        use(y)',
      ],
      expected: ['z: param -> L4', 'obj: param -> L4', 'y: L4 -> L6', 'y: L4 -> use(y)@L6'],
    },
    {
      title: 'y, obj.a = Z, 2 with Z a global: loading Z can raise first, so the old y reaches too',
      source: [
        'def f(obj):',
        '    y = 0',
        '    try:',
        '        y, obj.a = Z, 2',
        '    except E:',
        '        use(y)',
      ],
      expected: [
        'obj: param -> L4',
        'y: L2 -> L6',
        'y: L4 -> L6',
        'y: L2 -> use(y)@L6',
        'y: L4 -> use(y)@L6',
      ],
    },
    {
      title: 'del x raises only while x is unbound, so no x reaches the handler (decision 282)',
      source: [
        'def f(a):',
        '    x = 0',
        '    try:',
        '        del x, a[0]',
        '    except E:',
        '        use(x)',
      ],
      expected: ['a: param -> L4'],
    },
    {
      title: 'a walrus before the first raise replaces the old def on the exception edge',
      source: [
        'def f(g):',
        '    x = 0',
        '    try:',
        '        t = (x := 1, g())',
        '    except E:',
        '        use(x)',
      ],
      expected: ['g: param -> L4', 'x: L4 -> L6', 'x: L4 -> use(x)@L6'],
    },
    {
      title: "a store that is the node's last step never reaches the handler",
      source: [
        'def f(v):',
        '    z = 0',
        '    try:',
        '        z = v()',
        '    except E:',
        '        use(z)',
      ],
      expected: ['v: param -> L4', 'z: L2 -> L6', 'z: L2 -> use(z)@L6'],
    },
    {
      title: 'a node with an exception edge but no raise step carries nothing on it',
      source: [
        'def f():',
        '    x = 0',
        '    try:',
        '        x, y = 1, 2',
        '    except E:',
        '        use(x)',
      ],
      expected: [],
    },
  ]);
});

describe('CATCH (decision 281 Q-A and the implicit del)', () => {
  check([
    {
      title: 'no match: a walrus in the except type is done, so the old def is replaced',
      source: [
        'def f(E):',
        '    y = 0',
        '    try:',
        '        g()',
        '    except (y := E):',
        '        pass',
        '    except Exception:',
        '        use(y)',
      ],
      expected: ['E: param -> L5', 'y: L5 -> L8', 'y: L5 -> use(y)@L8'],
    },
    {
      title: 'the as name binds in the body and is deleted on the way out of it',
      source: [
        'def f():',
        '    e = 0',
        '    try:',
        '        g()',
        '    except E as e:',
        '        h(e)',
        '    use(e)',
      ],
      expected: ['e: L5 -> L6', 'e: L5 -> h(e)@L6', 'e: L2 -> L7', 'e: L2 -> use(e)@L7'],
    },
    {
      title: 'an exception edge out of the handler body deletes the name too',
      source: [
        'def f():',
        '    e = 0',
        '    try:',
        '        try:',
        '            g()',
        '        except E as e:',
        '            h(e)',
        '    except Exception:',
        '        use(e)',
      ],
      expected: ['e: L6 -> L7', 'e: L6 -> h(e)@L7', 'e: L2 -> L9', 'e: L2 -> use(e)@L9'],
    },
  ]);
});

describe('CASE (decision 281 Q-A)', () => {
  check([
    {
      title: 'a failed pattern binds no capture',
      source: [
        'def f(s):',
        '    x = 0',
        '    match s:',
        '        case [x]:',
        '            pass',
        '        case _:',
        '            use(x)',
        '    return x',
      ],
      expected: [
        's: param -> L3',
        'x: L2 -> L7',
        'x: L2 -> use(x)@L7',
        'x: L2 -> L8',
        'x: L4 -> L8',
      ],
    },
    {
      title: "a failed guard leaves the captures bound, and the guard's read is inside the node",
      source: [
        'def f(s):',
        '    x = 0',
        '    match s:',
        '        case [x] if x > 0:',
        '            pass',
        '        case _:',
        '            use(x)',
      ],
      expected: [
        's: param -> L3',
        'x: L2 -> L7',
        'x: L4 -> L7',
        'x: L2 -> use(x)@L7',
        'x: L4 -> use(x)@L7',
      ],
    },
  ]);
});

describe('finally copies, projected (L4 Q3)', () => {
  check([
    {
      title: 'a def before a return does not reach the code after the finally',
      source: [
        'def f(c):',
        '    try:',
        '        if c:',
        '            x = 1',
        '            return',
        '        x = 2',
        '    finally:',
        '        pass',
        '    use(x)',
      ],
      expected: ['c: param -> L3', 'x: L6 -> L9', 'x: L6 -> use(x)@L9'],
    },
    {
      title: "a finally body's def and read are its original node's, each once",
      source: [
        'def f(c):',
        '    try:',
        '        g()',
        '    finally:',
        '        y = c',
        '    use(y)',
      ],
      expected: ['c: param -> L5', 'y: L5 -> L6', 'y: L5 -> use(y)@L6'],
    },
  ]);
});

describe('deferred calls (L4 Q2 Option B)', () => {
  check([
    {
      title: "a lambda's call takes a parameter that is the name's only definition",
      source: ['def f(a, h):', '    g = lambda: h(a)', '    return g'],
      expected: ['a: param -> ~h(a)', 'g: L2 -> L3'],
    },
    {
      title: 'a name with two definitions gives a deferred call nothing',
      source: ['def f(a, h):', '    g = lambda: h(a)', '    a = 1', '    return g'],
      expected: ['g: L2 -> L4'],
    },
    {
      title: 'the only definition may come after the lambda',
      source: ['def f(h):', '    g = lambda: h(b)', '    b = 1', '    return g'],
      expected: ['b: L3 -> ~h(b)', 'g: L2 -> L4'],
    },
    {
      title: 'a deleted name gives a deferred call nothing',
      source: ['def f(h):', '    b = 1', '    g = lambda: h(b)', '    del b', '    return g'],
      expected: ['g: L3 -> L5'],
    },
    {
      title: "a handler's as name gives a deferred call nothing (it is deleted on the way out)",
      source: [
        'def f(h):',
        '    try:',
        '        g()',
        '    except E as e:',
        '        k = lambda: h(e)',
        '        return k',
      ],
      expected: ['k: L5 -> L6'],
    },
    {
      title: "a generator's lazy call takes the function's name, never the comprehension's",
      source: ['def f(a, xs, h):', '    ys = (h(x, a) for x in xs)', '    return ys'],
      expected: ['xs: param -> L2', 'a: param -> ~h(x, a)', 'ys: L2 -> L3'],
    },
  ]);
});

describe('decision 282: a raise only an unbound local can cause', () => {
  check([
    {
      title:
        "a bound local's load cannot raise, so a later def never reaches the handler through it",
      source: [
        'def f(g):',
        '    text = 0',
        '    try:',
        '        text = g()',
        '        return text',
        '    except E:',
        '        use(text)',
      ],
      expected: ['g: param -> L4', 'text: L4 -> L5', 'text: L2 -> L7', 'text: L2 -> use(text)@L7'],
    },
    {
      title: 'a local unbound on one path: its load carries the other names, never its own',
      source: [
        'def f(c):',
        '    y = 0',
        '    if c:',
        '        x = 1',
        '    try:',
        '        y = 1',
        '        z = x',
        '    except NameError:',
        '        use(x, y)',
      ],
      expected: ['c: param -> L3', 'x: L4 -> L7', 'y: L6 -> L9', 'y: L6 -> use(x, y)@L9'],
    },
    {
      title: 'a del makes its name unbound',
      source: [
        'def f(c):',
        '    x = 0',
        '    if c:',
        '        del x',
        '    try:',
        '        y = 1',
        '        z = x',
        '    except NameError:',
        '        use(y)',
      ],
      expected: ['c: param -> L3', 'x: L2 -> L7', 'y: L6 -> L9', 'y: L6 -> use(y)@L9'],
    },
    {
      title: 'leaving a handler makes its as name unbound',
      source: [
        'def f():',
        '    e = 0',
        '    try:',
        '        g()',
        '    except E as e:',
        '        pass',
        '    y = 0',
        '    try:',
        '        y = 1',
        '        z = e',
        '    except NameError:',
        '        use(y)',
      ],
      expected: ['e: L2 -> L10', 'y: L9 -> L12', 'y: L9 -> use(y)@L12'],
    },
    {
      title: 'a parameter is bound at entry',
      source: [
        'def f(a):',
        '    y = 0',
        '    try:',
        '        y = 1',
        '        z = a',
        '    except E:',
        '        use(y)',
      ],
      expected: ['a: param -> L5'],
    },
    {
      title: 'a def that is not definite leaves its name possibly unbound',
      source: [
        'def f(c, g):',
        '    y = 0',
        '    try:',
        '        c and (x := g())',
        '        y = 1',
        '        z = x',
        '    except NameError:',
        '        use(y)',
      ],
      expected: [
        'c: param -> L4',
        'g: param -> L4',
        'x: L4 -> L6',
        'y: L2 -> L8',
        'y: L5 -> L8',
        'y: L2 -> use(y)@L8',
        'y: L5 -> use(y)@L8',
      ],
    },
  ]);
});

describe('kills and names outside locals', () => {
  check([
    {
      title: "a del removes the name's definitions on a normal edge",
      source: ['def f():', '    x = 0', '    del x', '    return x'],
      expected: [],
    },
    {
      title: 'a read after a kill in the same node is satisfied inside it',
      source: ['def f(a):', '    x = 0', '    del x, a[x]'],
      expected: ['a: param -> L3'],
    },
    {
      title: 'a parameter outside locals defines nothing, and a call does not read it',
      source: [
        'def f(a, h):',
        '    def g():',
        '        nonlocal a',
        '        a = 1',
        '    g()',
        '    h(a)',
      ],
      expected: ['g: L2 -> L5', 'h: param -> L6'],
    },
    {
      title: 'two calls with the same text are two readers',
      source: ['def f(a):', '    return k(a) + k(a)'],
      expected: ['a: param -> L2', 'a: param -> k(a)@L2', 'a: param -> k(a)@L2'],
    },
  ]);
});

describe('loops and handlers, round two', () => {
  check([
    {
      title: "a while test's walrus is done on its false edge",
      source: ['def f(g):', '    y = 0', '    while (y := g()):', '        pass', '    return y'],
      expected: ['g: param -> L3', 'y: L3 -> L5'],
    },
    {
      title: 'an exhausted FOR has not bound its target, even with a raise after it',
      source: [
        'def f(xs, a):',
        '    y = 0',
        '    for y, a.b in xs:',
        '        return y',
        '    return y',
      ],
      expected: ['xs: param -> L3', 'a: param -> L3', 'y: L3 -> L4', 'y: L2 -> L5'],
    },
    {
      title:
        "the FOR's exception edge: the entry's cuts over the entering defs, and the loop's over the back edge",
      source: [
        'def f(g):',
        '    y = 0',
        '    try:',
        '        for i in (g(), (y := 1)):',
        '            y = 2',
        '    except E:',
        '        use(y)',
      ],
      expected: [
        'g: param -> L4',
        'y: L2 -> L7',
        'y: L4 -> L7',
        'y: L5 -> L7',
        'y: L2 -> use(y)@L7',
        'y: L4 -> use(y)@L7',
        'y: L5 -> use(y)@L7',
      ],
    },
    {
      title: "the entry's walrus does not replace the back edge's def",
      source: ['def f(xs):', '    for i in (y := xs):', '        y = 2', '    return y'],
      expected: ['xs: param -> L2', 'y: L2 -> L4', 'y: L3 -> L4'],
    },
    {
      title: 'the entry part and the loop part read on their own',
      source: ['def f(a, xs):', '    for a[y] in (y := xs):', '        pass'],
      expected: ['xs: param -> L2', 'a: param -> L2', 'y: L2 -> L2'],
    },
    {
      title: 'a continue nested in the body is a back edge',
      source: [
        'def f(xs, c):',
        '    for x in xs:',
        '        if c:',
        '            xs = g()',
        '            continue',
        '        pass',
      ],
      expected: ['xs: param -> L2', 'c: param -> L3'],
    },
    {
      title: 'a continue out of a handler deletes its as name',
      source: [
        'def f(xs):',
        '    e = 0',
        '    for x in xs:',
        '        use(e)',
        '        try:',
        '            g()',
        '        except E as e:',
        '            continue',
      ],
      expected: ['xs: param -> L3', 'e: L2 -> L4', 'e: L2 -> use(e)@L4'],
    },
    {
      title: 'an edge between two statements of a handler body keeps the as name',
      source: [
        'def f():',
        '    try:',
        '        g()',
        '    except E as e:',
        '        h(e)',
        '        k(e)',
      ],
      expected: ['e: L4 -> L5', 'e: L4 -> h(e)@L5', 'e: L4 -> L6', 'e: L4 -> k(e)@L6'],
    },
    {
      title: 'a return out of a handler deletes its as name before the finally runs',
      source: [
        'def f():',
        '    e = 0',
        '    try:',
        '        try:',
        '            g()',
        '        except E as e:',
        '            return',
        '    finally:',
        '        use(e)',
      ],
      expected: ['e: L2 -> L9', 'e: L2 -> use(e)@L9'],
    },
  ]);
});

describe('post-implementation: an edge no execution takes', () => {
  check([
    {
      title: "a handler's exit edge that carries nothing does not make its as name unbound",
      source: [
        'def f():',
        '    e = 0',
        '    try:',
        '        try:',
        '            g()',
        '        except E as e:',
        '            x, w = 1, 2',
        '            return',
        '    except Exception:',
        '        pass',
        '    y = 1',
        '    try:',
        '        z = e',
        '    except NameError:',
        '        use(y)',
      ],
      expected: ['e: L2 -> L13'],
    },
    {
      title: "a handler reached by a name's own NameError still knows the name may be unbound",
      source: [
        'def f(c):',
        '    if c:',
        '        x = 1',
        '    try:',
        '        z = x',
        '        x = 2',
        '    except NameError:',
        '        y = 1',
        '    try:',
        '        w = x',
        '    except NameError:',
        '        use(y)',
      ],
      expected: [
        'c: param -> L2',
        'x: L3 -> L5',
        'x: L6 -> L10',
        'y: L8 -> L12',
        'y: L8 -> use(y)@L12',
      ],
    },
  ]);
});

describe('deferred calls, round two', () => {
  check([
    {
      title: "a FOR entry's walrus is a definition",
      source: [
        'def f(xs, h):',
        '    for i in (y := xs):',
        '        pass',
        '    return lambda: h(y)',
      ],
      expected: ['xs: param -> L2', 'y: L2 -> ~h(y)'],
    },
    {
      title: 'a def in a finally body is one definition, however many copies',
      source: [
        'def f(h):',
        '    try:',
        '        g()',
        '    finally:',
        '        b = 1',
        '    k = lambda: h(b)',
        '    return k',
      ],
      expected: ['b: L5 -> ~h(b)', 'k: L6 -> L7'],
    },
    {
      title: 'two def events in one node are two definitions',
      source: ['def f(h):', '    x = (x := 1)', '    g = lambda: h(x)', '    return g'],
      expected: ['g: L3 -> L4'],
    },
  ]);
});

describe('the result', () => {
  it('is ordered by reader (nodes, then calls, then deferred calls), then source, then variable', async () => {
    const got = await analyse(
      ['def f(a, b):', '    c = a + b', '    h(c, a)', '    k = lambda: h(b)', ''].join('\n'),
    );
    expect(got).toEqual([
      'a: param -> L2',
      'b: param -> L2',
      'a: param -> L3',
      'c: L2 -> L3',
      'a: param -> h(c, a)@L3',
      'c: L2 -> h(c, a)@L3',
      'b: param -> ~h(b)',
    ]);
  });

  it.each([
    [
      'calls by start, then end: an outer call before the call in its argument',
      ['def f(a):', '    return h(a, g(a))'],
      ['a: param -> L2', 'a: param -> h(a, g(a))@L2', 'a: param -> g(a)@L2'],
    ],
    [
      'parameters in declaration order, not by name',
      ['def f(b, a):', '    return a + b'],
      ['b: param -> L2', 'a: param -> L2'],
    ],
    [
      'variables of one reader and one source by code unit',
      ['def f():', '    y, x = 1, 2', '    return y + x'],
      ['x: L2 -> L3', 'y: L2 -> L3'],
    ],
    [
      'deferred calls by start',
      ['def f(a, b, h):', '    k = lambda: (h(b), h(a))', '    return k'],
      ['k: L2 -> L3', 'b: param -> ~h(b)', 'a: param -> ~h(a)'],
    ],
  ])('is ordered: %s', async (_title, source, expected) => {
    expect(await analyse([...source, ''].join('\n'))).toEqual(expected);
  });

  it('is undefined when the finally expansion is', async () => {
    // Both have a finally, so the expansion of f's body is matched against other's nodes and fails
    // (build.ts: a copy that matches no node of cfg). With no finally the expansion is the identity.
    const source = [
      'def f(a):',
      '    try:',
      '        return a',
      '    finally:',
      '        pass',
      'def other(b):',
      '    b = 1',
      '    try:',
      '        return b',
      '    finally:',
      '        pass',
      '',
    ];
    const got = await withTree(source.join('\n'), (root) => {
      const [definition, other] = root.namedChildren;
      const body = definition?.childForFieldName('body');
      const otherBody = other?.childForFieldName('body');
      if (definition === undefined || body == null || otherBody == null) throw new Error('no body');
      const cfg = buildMethodCfg(otherBody, pythonStatements);
      if (cfg === undefined) throw new Error('no CFG');
      return reachingDefinitions({
        definition,
        body,
        statements: pythonStatements,
        flow: pythonFlow,
        cfg,
        params: ['a'],
      });
    });
    expect(got).toBeUndefined();
  });

  it('is undefined when the definition is not a function the hook reads', async () => {
    const got = await withTree(['def f(a):', '    return a', ''].join('\n'), (root) => {
      const definition = firstOf(root, 'function_definition');
      const body = definition.childForFieldName('body');
      if (body === null) throw new Error('no body');
      const cfg = buildMethodCfg(body, pythonStatements);
      if (cfg === undefined) throw new Error('no CFG');
      return reachingDefinitions({
        definition: body,
        body,
        statements: pythonStatements,
        flow: pythonFlow,
        cfg,
        params: ['a'],
      });
    });
    expect(got).toBeUndefined();
  });
});

// L5b (decision 300). The literal while's new exception edge carries the state of its back edges only:
// CPython runs its eval-breaker check at the back jump, after an iteration, so x = 2 reaches use(x) and
// x = 1, which every iteration rebinds before the first check, does not. The with's new way on carries the
// WITH's state before its raise, like any WITH exception edge: y = p reaches the return it now leads to.
describe('L5b: the new ways in and out', () => {
  check([
    {
      title:
        "a finally entered only by a literal while's back jump receives the loop's definitions only",
      source: [
        'def f():',
        '    x = 1',
        '    try:',
        '        while True:',
        '            x = 2',
        '    finally:',
        '        use(x)',
      ],
      expected: ['x: L5 -> L7', 'x: L5 -> use(x)@L7'],
    },
    {
      title: "in a with, the back jump's exception carries the loop's definitions past the with",
      source: [
        'def f(a):',
        '    x = 1',
        '    with a:',
        '        while True:',
        '            x = 2',
        '    use(x)',
      ],
      expected: ['a: param -> L3', 'x: L5 -> L6', 'x: L5 -> use(x)@L6'],
    },
    {
      title: 'with s, open(p): a definition before the with reaches the code after it',
      source: [
        'def f(p):',
        '    y = p',
        '    with s, open(p):',
        '        return y',
        '    return y',
      ],
      expected: [
        'p: param -> L2',
        'p: param -> L3',
        'p: param -> open(p)@L3',
        'y: L2 -> L4',
        'y: L2 -> L5',
      ],
    },
    // Round two (reviews A and B). dis: `26 to 48 -> 132` starts at STORE_FAST x; open(p) and its
    // __enter__ propagate. So x = 1 never reaches `return x` by the way on.
    {
      title:
        'the way on carries only what follows the first __enter__: x = 1 does not reach return x',
      source: [
        'def f(p):',
        '    x = 1',
        '    with open(p) as x, lock:',
        '        return 1',
        '    return x',
      ],
      expected: ['p: param -> L3', 'p: param -> open(p)@L3', 'x: L3 -> L5'],
    },
    {
      title: "an outer with's __exit__ may suppress open(p): that edge carries every cut",
      source: [
        'def f(p):',
        '    x = 1',
        '    with c:',
        '        with open(p) as x, lock:',
        '            return 1',
        '    return x',
      ],
      expected: ['p: param -> L4', 'p: param -> open(p)@L4', 'x: L2 -> L6', 'x: L4 -> L6'],
    },
    {
      title: 'one item whose as store can raise: the way on carries the state before the store',
      source: [
        'def f(p, o):',
        '    x = 1',
        '    with p as o.y:',
        '        x = 2',
        '        return 1',
        '    return x',
      ],
      expected: ['o: param -> L3', 'p: param -> L3', 'x: L2 -> L6'],
    },
    {
      title:
        "an unpacking store's raise merged into __enter__'s: the way on carries that step's state",
      source: [
        'def f(p):',
        '    x = 1',
        '    with p as (x, y):',
        '        return 1',
        '    return x',
      ],
      expected: ['p: param -> L3', 'x: L2 -> L5'],
    },
    {
      title: 'a while whose condition raises keeps IN on its exception edge: x = 1 reaches',
      source: [
        'def f():',
        '    x = 1',
        '    try:',
        '        while c():',
        '            x = 2',
        '    finally:',
        '        use(x)',
      ],
      expected: ['x: L2 -> L7', 'x: L2 -> use(x)@L7', 'x: L5 -> L7', 'x: L5 -> use(x)@L7'],
    },
    {
      title: "a literal while's IN is unchanged: its body reads x = 1 on the first iteration",
      source: [
        'def f():',
        '    x = 1',
        '    try:',
        '        while True:',
        '            y = x',
        '            x = 2',
        '    finally:',
        '        use(x)',
      ],
      expected: ['x: L2 -> L5', 'x: L6 -> L5', 'x: L6 -> L8', 'x: L6 -> use(x)@L8'],
    },
    {
      title: 'a continue is a back edge: BACK carries its state',
      source: [
        'def f():',
        '    x = 1',
        '    try:',
        '        while True:',
        '            x = 2',
        '            continue',
        '    finally:',
        '        use(x)',
      ],
      expected: ['x: L5 -> L8', 'x: L5 -> use(x)@L8'],
    },
    {
      title: 'BACK leaves out a back edge from unreachable code: x = 3 after a continue',
      source: [
        'def f():',
        '    x = 1',
        '    try:',
        '        while True:',
        '            x = 2',
        '            if c():',
        '                continue',
        '                x = 3',
        '    finally:',
        '        use(x)',
      ],
      expected: ['x: L5 -> L10', 'x: L5 -> use(x)@L10'],
    },
    // Sabotage gaps (L5b mutants 11, 16 and 17).
    {
      title:
        "a way on that a finally's continue re-delivers to the loop keeps its cuts: x = 1 never reaches",
      source: [
        'def f(p, c):',
        '    while c:',
        '        x = 1',
        '        try:',
        '            continue',
        '        finally:',
        '            with open(p) as x, lock:',
        '                pass',
        '    return x',
      ],
      expected: ['c: param -> L2', 'p: param -> L7', 'p: param -> open(p)@L7', 'x: L7 -> L9'],
    },
    {
      title: 'a body that rebinds nothing: x = 1 reaches the finally by the back jump',
      source: [
        'def f():',
        '    x = 1',
        '    try:',
        '        while True:',
        '            pass',
        '    finally:',
        '        use(x)',
      ],
      expected: ['x: L2 -> L7', 'x: L2 -> use(x)@L7'],
    },
    {
      title: "a while whose condition raises is the handler's only way in: its IN, x = 1 included",
      source: [
        'def f():',
        '    x = 1',
        '    try:',
        '        while c():',
        '            x = 2',
        '        x = 3',
        '    except E:',
        '        use(x)',
      ],
      expected: ['x: L2 -> L8', 'x: L2 -> use(x)@L8', 'x: L5 -> L8', 'x: L5 -> use(x)@L8'],
    },
  ]);
});

// L5c (decision 302): code the METHOD does not reach defines nothing and reads nothing. Its node is never
// executed (CPython 3.12 dis: no instruction on its line, or a handler no raising instruction enters), so
// an answer from it is a false flow. Every other answer stays.
describe('L5c: nothing flows out of unreachable code', () => {
  check([
    {
      title: "a while False body's definition does not reach the code after the loop",
      source: ['def f():', '    x = 1', '    while False:', '        x = 2', '    use(x)'],
      expected: ['x: L2 -> L5', 'x: L2 -> use(x)@L5'],
    },
    {
      title: 'a definition after a raise does not reach the code after its handler',
      source: [
        'def f():',
        '    x = 1',
        '    try:',
        '        raise E',
        '        x = 2',
        '    except E:',
        '        pass',
        '    use(x)',
      ],
      expected: ['x: L2 -> L8', 'x: L2 -> use(x)@L8'],
    },
    {
      title: "a definition after a break does not come back by the endless loop's back edge",
      source: [
        'def f():',
        '    x = 1',
        '    while True:',
        '        break',
        '        x = 2',
        '    use(x)',
      ],
      expected: ['x: L2 -> L6', 'x: L2 -> use(x)@L6'],
    },
    {
      title: 'code after a return neither defines nor reads',
      source: ['def f():', '    x = 1', '    return x', '    x = 2', '    use(x)'],
      expected: ['x: L2 -> L3'],
    },
    {
      title: 'a dead loop body reads nothing, not even its own definition',
      source: ['def f():', '    while False:', '        x = 2', '        use(x)'],
      expected: [],
    },
    {
      title: "a deferred call's argument whose only definition is unreachable has no edge",
      source: ['def f():', '    g = lambda: use(x)', '    return g', '    x = 1'],
      expected: ['g: L2 -> L3'],
    },
    {
      title:
        'an unreachable second definition still counts: the deferred call takes no edge (nothing added)',
      source: ['def f():', '    x = 1', '    g = lambda: use(x)', '    return g', '    x = 2'],
      expected: ['g: L3 -> L4'],
    },
    {
      title: 'a handler of a try whose body cannot raise defines nothing',
      source: [
        'def f():',
        '    x = 1',
        '    try:',
        '        pass',
        '    except E:',
        '        x = 2',
        '    use(x)',
      ],
      expected: ['x: L2 -> L7', 'x: L2 -> use(x)@L7'],
    },
    {
      title: 'a finally copy that only unreachable code enters carries nothing into the finally',
      source: [
        'def f(c):',
        '    x = 1',
        '    try:',
        '        if c:',
        '            return x',
        '        return 0',
        '        x = 2',
        '    finally:',
        '        use(x)',
      ],
      expected: ['c: param -> L4', 'x: L2 -> L5', 'x: L2 -> L9', 'x: L2 -> use(x)@L9'],
    },
    {
      title: 'kept: a handler entered only by an exception edge is reachable',
      source: [
        'def f():',
        '    x = 1',
        '    try:',
        '        x = g()',
        '    except E:',
        '        use(x)',
      ],
      expected: ['x: L2 -> L6', 'x: L2 -> use(x)@L6'],
    },
    {
      title: 'kept: an endless loop body that breaks reaches the code after the loop',
      source: [
        'def f(c):',
        '    x = 1',
        '    while True:',
        '        x = 2',
        '        if c:',
        '            break',
        '    use(x)',
      ],
      expected: ['c: param -> L5', 'x: L4 -> L7', 'x: L4 -> use(x)@L7'],
    },
  ]);
});

// L5c (decision 302): a parenthesized with item binds its target, as CPython 3.12's ast gives it (one
// item, `a` as `x`; the trailing-comma form too).
describe('L5c: a parenthesized with item binds', () => {
  check([
    {
      title: 'with (a as x): and with (a as y,): bind their targets for the body',
      source: [
        'def f(a):',
        '    with (a as x):',
        '        use(x)',
        '    with (a as y,):',
        '        use(y)',
      ],
      expected: [
        'a: param -> L2',
        'a: param -> L4',
        'x: L2 -> L3',
        'x: L2 -> use(x)@L3',
        'y: L4 -> L5',
        'y: L4 -> use(y)@L5',
      ],
    },
    {
      title: 'the binding replaces an earlier one: x = 1 does not reach past with (a as x)',
      source: ['def f(a):', '    x = 1', '    with (a as x):', '        pass', '    return x'],
      expected: ['a: param -> L3', 'x: L3 -> L5'],
    },
  ]);
});

// L5c round two (reviews A and B). Each fixture's CPython 3.12 compile (co_lines) was checked: the lines
// called unreachable have no instruction.
describe('L5c round two: every kind of edge, every copy, every reader', () => {
  check([
    {
      title:
        'per copy: the normal copy of a reached finally that only dead code enters carries nothing',
      source: [
        'def f(c):',
        '    x = 1',
        '    while c:',
        '        try:',
        '            return',
        '            pass',
        '        finally:',
        '            x = 2',
        '    use(x)',
      ],
      expected: ['c: param -> L3', 'x: L2 -> L9', 'x: L2 -> use(x)@L9'],
    },
    {
      title: "a dead node's exception edge carries nothing to a reached handler",
      source: [
        'def f():',
        '    x = 1',
        '    try:',
        '        raise E',
        '        g(x := 2)',
        '    except E:',
        '        use(x)',
      ],
      expected: ['x: L2 -> L7', 'x: L2 -> use(x)@L7'],
    },
    {
      title: "a dead IF's true and false edges carry nothing back to a reached loop",
      source: [
        'def f():',
        '    x = 1',
        '    while True:',
        '        break',
        '        if (x := 2):',
        '            pass',
        '    use(x)',
      ],
      expected: ['x: L2 -> L7', 'x: L2 -> use(x)@L7'],
    },
    {
      title: "a dead FOR does not read its own entry's walrus",
      source: ['def f(a):', '    return', '    for a[i] in (i := [0]):', '        pass'],
      expected: [],
    },
    {
      title: 'a dead single definition is dropped with finally copies shifting the indices',
      source: [
        'def f():',
        '    try:',
        '        g = lambda: use(x)',
        '    finally:',
        '        pass',
        '    return g',
        '    x = 1',
      ],
      expected: ['g: L3 -> L6'],
    },
    {
      title: 'kept: a single definition in a finally that one copy reaches and another does not',
      source: [
        'def f():',
        '    try:',
        '        g = lambda: use(x)',
        '        return g',
        '        pass',
        '    finally:',
        '        x = 1',
      ],
      expected: ['g: L3 -> L4', 'x: L7 -> ~use(x)'],
    },
    {
      title: 'an unreachable del still blocks the deferred edge (nothing added)',
      source: ['def f():', '    x = 1', '    g = lambda: use(x)', '    return g', '    del x'],
      expected: ['g: L3 -> L4'],
    },
    {
      title: 'a deferred call written in unreachable code reads nothing: the lambda is never made',
      source: ['def f():', '    x = 1', '    return', '    g = lambda: use(x)'],
      expected: [],
    },
  ]);
});

// L5d (decisions 306 and 311): a body CPython never compiles (its condition folded at optimize 0 and 1,
// dis: no instruction on its lines) is unreachable, so L5c's rule drops what it defines.
describe('L5d: nothing flows out of a body whose condition CPython folds', () => {
  check([
    {
      title: 'if not True and while 1 - 1 bodies define nothing that reaches on',
      source: [
        'def f():',
        '    x = 1',
        '    if not True:',
        '        x = 2',
        '    while 1 - 1:',
        '        x = 3',
        '    use(x)',
      ],
      expected: ['x: L2 -> L7', 'x: L2 -> use(x)@L7'],
    },
    {
      title: 'g() and False evaluates g() but never enters its body',
      source: ['def f():', '    x = 1', '    if g() and False:', '        x = 2', '    use(x)'],
      expected: ['x: L2 -> L5', 'x: L2 -> use(x)@L5'],
    },
    {
      title: 'a case guard folded false: its body defines nothing',
      source: [
        'def f():',
        '    x = 1',
        '    match g():',
        '        case _ if 0:',
        '            x = 2',
        '    use(x)',
      ],
      expected: ['x: L2 -> L6', 'x: L2 -> use(x)@L6'],
    },
    {
      title: 'if __debug__ keeps both ways (D1: True at optimize 0, False at optimize 1)',
      source: ['def f():', '    x = 1', '    if __debug__:', '        x = 2', '    use(x)'],
      expected: ['x: L2 -> L5', 'x: L2 -> use(x)@L5', 'x: L4 -> L5', 'x: L4 -> use(x)@L5'],
    },
  ]);
});

// L5e (decision 324): `if t'':` runs its body on 3.14 and later (a Template is true), and CPython keeps
// both branches (dis on python:3.14-slim and python:3.15-slim, optimize 0 and 1), so both definitions
// reach on.
describe('L5e: a template-string condition keeps both ways', () => {
  check([
    {
      title: "if t'' and while t'' bodies are reached",
      source: [
        'def f():',
        '    x = 1',
        "    if t'':",
        '        x = 2',
        "    while t'' and x:",
        '        x = 3',
        '    use(x)',
      ],
      expected: [
        'x: L2 -> L5',
        'x: L2 -> L7',
        'x: L2 -> use(x)@L7',
        'x: L4 -> L5',
        'x: L4 -> L7',
        'x: L4 -> use(x)@L7',
        'x: L6 -> L5',
        'x: L6 -> L7',
        'x: L6 -> use(x)@L7',
      ],
    },
  ]);
});
