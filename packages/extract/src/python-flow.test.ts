// Python's reaching-definition event reader (CPG layers phase 2 part L4a, U11.4.1; L4 design Q1-Q4,
// controller decisions 271, 274 and 275). Every expected sequence is derived from python-flow.ts's
// contract and CPython's evaluation order, never from running the reader. For decision 275 the earlier
// hand values got a raise after each name load. Every other change (a load of a non-local name, del,
// creating a function, lambda or alias, `case None`) was checked by hand against an independent
// oracle. A node is named LABEL[/type]@row:col by its header's start (0-based); `call:row:col:args`
// is a call event at its CALL node's start, `!` a raise step, `may:x` a def that is not definite.
// N2 (BMO-196, controller decision 350 Q3): a def or class statement's decorators, defaults and bases
// give call events now, as their calls are CALLs of the function (was: none, `noCall`). A decorator's
// CALL node is the `decorator` itself (Pass B's id is keyed there), so its event is at the `@`. When
// the decorator is a call (`@d(a)`), the CALL is that call: its event comes where CPython makes it,
// before the defaults, with its bare-name arguments. When it is a name or an attribute (`@d`), the
// CALL is the decorator applied: CPython calls it after making the function or class (after the
// defaults or the bases), innermost decorator first, then stores the name; no arguments. A call in a
// decorator's callee part, or inside a decorator that is no CALL, is a CALL too (decision 350c), so it
// gives its event where CPython makes it; the application of a decorator that is no CALL has none (its
// callee is computed: BMO-200). Annotations still run nothing here (C4 Q2).
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isWorkspacePath, type WorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import { buildMethodCfg } from './cfg/build';
import type { CfgNode, FlowEvent, NodeFlow } from './cfg/types';
import type { SyntaxNode } from './contract';
import { pythonStatements } from './python';
import { pythonFlow, pythonFunctionNames } from './python-flow';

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

/** The first node of `type` (pre-order) whose `name` field is `name`. */
function find(root: SyntaxNode, type: string, name: string): SyntaxNode {
  const stack = [root];
  for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
    if (node.type === type && node.childForFieldName('name')?.text === name) return node;
    stack.push(...node.namedChildren.toReversed());
  }
  throw new Error(`no ${type} ${name}`);
}

async function withTree<T>(source: string, use: (root: SyntaxNode) => T): Promise<T> {
  const parsed = await service.parse({ key: MAIN, text: source });
  if (!parsed.ok) throw new Error(parsed.error.message);
  try {
    return use(parsed.handle.root);
  } finally {
    parsed.handle.release();
  }
}

function render(events: readonly FlowEvent[]): string[] {
  return events.map((e) => {
    switch (e.kind) {
      case 'use':
        return `use:${e.name}`;
      case 'def':
        return `${e.definite ? 'def' : 'may'}:${e.name}`;
      case 'kill':
        return `kill:${e.name}`;
      case 'call':
        return `call:${e.call.type === 'call' || e.call.type === 'decorator' ? '' : 'NOT-A-CALL:'}${e.call.startPosition.row}:${e.call.startPosition.column}:${e.args.join(',')}`;
      case 'raise':
        return '!';
    }
    return `UNKNOWN:${JSON.stringify(e)}`;
  });
}

interface Rendered {
  readonly entry: string[];
  readonly steps: string[];
  readonly deferred: string[];
}

function renderFlow(flow: NodeFlow): Rendered {
  return {
    entry: render(flow.entry),
    steps: render(flow.steps),
    deferred: flow.deferred.map(
      (d) => `${d.call.startPosition.row}:${d.call.startPosition.column}:${d.args.join(',')}`,
    ),
  };
}

function nodeName(node: CfgNode): string {
  if (!('header' in node)) return node.label;
  const sub = 'type' in node ? `/${node.type}` : '';
  const at = node.header.node.startPosition;
  return `${node.label}${sub}@${at.row}:${at.column}`;
}

/** Every statement-tier node of function `f` by name, with its rendered flow over f's locals. */
async function flows(source: string): Promise<Record<string, Rendered>> {
  return withTree(source, (root) => {
    const fn = find(root, 'function_definition', 'f');
    const locals = pythonFlow.locals(fn);
    if (locals === undefined) throw new Error('no locals for f');
    const body = fn.childForFieldName('body');
    if (body === null) throw new Error('no body');
    const cfg = buildMethodCfg(body, pythonStatements);
    if (cfg === undefined) throw new Error('no CFG');
    const out: Record<string, Rendered> = {};
    for (const node of cfg.nodes) {
      if (!('header' in node)) continue;
      out[nodeName(node)] = renderFlow(pythonFlow.flow(node.header.node, locals));
    }
    return out;
  });
}

async function localsOf(source: string): Promise<string[]> {
  return withTree(source, (root) => {
    const set = pythonFlow.locals(find(root, 'function_definition', 'f'));
    if (set === undefined) throw new Error('no locals');
    return [...set].toSorted();
  });
}

interface Case {
  readonly title: string;
  readonly source: string;
  readonly at: string;
  readonly steps: readonly string[];
  readonly entry?: readonly string[];
  readonly deferred?: readonly string[];
}

function check(cases: readonly Case[]): void {
  it.each(cases.map((c) => [c.title, c] as const))('%s', async (_title, c) => {
    const all = await flows(c.source);
    expect(Object.keys(all)).toContain(c.at);
    expect(all[c.at]).toEqual({
      entry: c.entry ?? [],
      steps: c.steps,
      deferred: c.deferred ?? [],
    });
  });
}

describe('decisions 271, 274 and 275: the forms whose defs precede a later raising step', () => {
  check([
    {
      title: 'decision 274: a name value loads first, so the old def can reach the handler',
      source: 'def f(obj, z):\n    y, obj.a = z, 2\n',
      at: 'STATEMENT/assignment@1:4',
      steps: ['use:z', '!', 'def:y', 'use:obj', '!'],
    },
    {
      title: 'decision 274: del of a name raises before its kill',
      source: 'def f(x):\n    del x\n',
      at: 'STATEMENT/delete@1:4',
      steps: ['!', 'kill:x'],
    },
    {
      title:
        'decision 275: constants, displays, same-length unpacks (nested too) and local stores cannot raise',
      source: 'def f():\n    a, (b, c) = (1, "s"), [None, (True, ...)]\n',
      at: 'STATEMENT/assignment@1:4',
      steps: ['def:a', 'def:b', 'def:c'],
    },
    {
      title: 'a nested unpack from a value that is not a display raises',
      source: 'def f(v):\n    a, (b, c) = (1, "s"), v\n',
      at: 'STATEMENT/assignment@1:4',
      steps: ['use:v', '!', 'def:a', '!', 'def:b', 'def:c'],
    },
    {
      title: 'a store to a name that is not a local raises',
      source: 'def f():\n    global x\n    y, x = 1, 2\n',
      at: 'STATEMENT/assignment@2:4',
      steps: ['def:y', '!'],
    },
    {
      title: 'del of a name that is not a local raises, with no kill',
      source: 'def f(x):\n    global g\n    del x, g\n',
      at: 'STATEMENT/delete@2:4',
      steps: ['!', 'kill:x', '!'],
    },
    {
      title: 'building a display with a starred element raises after its last element',
      source: 'def f(a):\n    y = [*a, (w := 1)]\n',
      at: 'STATEMENT/assignment@1:4',
      steps: ['use:a', '!', 'def:w', '!', 'def:y'],
    },
    {
      title: 'C7: a class base walrus, then a metaclass keyword, then the build call',
      source: 'def f(B, M):\n    class C((b := B), metaclass=M):\n        pass\n',
      at: 'STATEMENT/class@1:4',
      steps: ['!', 'use:B', '!', 'def:b', 'use:M', '!', 'def:C'],
    },
    {
      title:
        'C7: decorators, defaults, keyword defaults, creation and decorator calls, then the store',
      source:
        'def f(d, e, b, c):\n    @d\n    @e\n    def g(p=(x := b), *, q=(y := c)):\n        pass\n',
      at: 'STATEMENT/def@1:4',
      // N2: was no call event. CPython: load d, load e, the defaults, MAKE_FUNCTION, call e, call d,
      // store g. So e's event (2:4), then d's (1:4), after the creation and before the store.
      steps: [
        'use:d',
        '!',
        'use:e',
        '!',
        'use:b',
        '!',
        'def:x',
        'use:c',
        '!',
        'def:y',
        '!',
        'call:2:4:',
        '!',
        'call:1:4:',
        '!',
        'def:g',
      ],
    },
    {
      title: 'a class body function is made before its bases; the build call after them',
      source: 'def f():\n    class K((yy := 1)):\n        pass\n',
      at: 'STATEMENT/class@1:4',
      steps: ['!', 'def:yy', '!', 'def:K'],
    },
    {
      title: 'decision 275: an empty dict display raises',
      source: 'def f():\n    y = {}\n',
      at: 'STATEMENT/assignment@1:4',
      steps: ['!', 'def:y'],
    },
    {
      title: 'decision 275: loading an augmented name raises before its operator',
      source: 'def f(x):\n    x += 1\n',
      at: 'STATEMENT/aug_assignment@1:4',
      steps: ['use:x', '!', 'def:x'],
    },
    {
      title: 'decision 275: a bare return evaluates nothing',
      source: 'def f():\n    return\n',
      at: 'RETURN@1:4',
      steps: [],
    },
    {
      title: 'a walrus argument before a call argument',
      source: 'def f(foo, g):\n    foo((x := 1), g())\n',
      at: 'STATEMENT/expression@1:4',
      steps: ['use:foo', '!', 'def:x', 'use:g', '!', 'call:1:18:', '!', 'call:1:4:', '!'],
    },
    {
      title: 'a tuple target with a name then an attribute, from a display: no unpacking raise',
      source: 'def f(obj):\n    y, obj.a = 1, 2\n',
      at: 'STATEMENT/assignment@1:4',
      steps: ['def:y', 'use:obj', '!'],
    },
    {
      title: 'a tuple target with a name then an attribute, from a name: unpacking can raise',
      source: 'def f(obj, v):\n    y, obj.a = v\n',
      at: 'STATEMENT/assignment@1:4',
      steps: ['use:v', '!', 'def:y', 'use:obj', '!'],
    },
    {
      title: 'a chained assignment to a name then an attribute',
      source: 'def f(b, v):\n    a = b.c = v\n',
      at: 'STATEMENT/assignment@1:4',
      steps: ['use:v', '!', 'def:a', 'use:b', '!'],
    },
    {
      title: 'a chained assignment to a name then a subscript',
      source: 'def f(b, i, v):\n    a = b[i] = v\n',
      at: 'STATEMENT/assignment@1:4',
      steps: ['use:v', '!', 'def:a', 'use:b', '!', 'use:i', '!'],
    },
    {
      title: 'a with of two items, each with an as-target',
      source: 'def f(p, q):\n    with open(p) as fh, open(q) as h:\n        pass\n',
      at: 'CONTROL_STRUCTURE/WITH@1:4',
      steps: [
        '!',
        'use:p',
        '!',
        'call:1:9:p',
        '!',
        'def:fh',
        '!',
        'use:q',
        '!',
        'call:1:24:q',
        '!',
        'def:h',
      ],
    },
    {
      title: 'a for target unpacked into a name and an attribute',
      source: 'def f(xs, o):\n    for k, o.a in xs:\n        pass\n',
      at: 'CONTROL_STRUCTURE/FOR@1:4',
      entry: ['use:xs', '!'],
      steps: ['!', 'def:k', 'use:o', '!'],
    },
    {
      title: 'an import of two modules',
      source: 'def f():\n    import m, nope\n',
      at: 'IMPORT@1:4',
      steps: ['!', 'def:m', '!', 'def:nope'],
    },
    {
      title: 'a walrus argument of the last call: the call raises after it',
      source: 'def f(v):\n    print(w := v)\n',
      at: 'STATEMENT/expression@1:4',
      steps: ['!', 'use:v', '!', 'def:w', 'call:1:4:', '!'],
    },
    {
      title: 'a plain store is the last action',
      source: 'def f(v):\n    z = v()\n',
      at: 'STATEMENT/assignment@1:4',
      steps: ['use:v', '!', 'call:1:8:', '!', 'def:z'],
    },
    {
      title: 'a walrus inside a subscript target, before the store',
      source: 'def f(d, v):\n    d[(k := 1)] = v\n',
      at: 'STATEMENT/assignment@1:4',
      steps: ['use:v', '!', 'use:d', '!', 'def:k', '!'],
    },
  ]);
});

describe('assignments, deletes and imports', () => {
  check([
    {
      title: 'a list target from a list display of the same length: no unpacking raise',
      source: 'def f(p, q):\n    [a, b] = [p, q]\n',
      at: 'STATEMENT/assignment@1:4',
      steps: ['use:p', '!', 'use:q', '!', 'def:a', 'def:b'],
    },
    {
      title: 'an annotated subscript with no value reads its parts',
      source: 'def f(d, k, T):\n    d[k]: T\n',
      at: 'STATEMENT/ann_assignment@1:4',
      steps: ['use:d', '!', 'use:k', '!'],
    },
    {
      title: 'a plain assignment',
      source: 'def f(a):\n    x = a\n',
      at: 'STATEMENT/assignment@1:4',
      steps: ['use:a', '!', 'def:x'],
    },
    {
      title: 'a starred unpack',
      source: 'def f(c):\n    a, *b = c\n',
      at: 'STATEMENT/assignment@1:4',
      steps: ['use:c', '!', 'def:a', 'def:b'],
    },
    {
      title: 'an augmented name: used, then the operator, then defined',
      source: 'def f(x, g):\n    x += g(x)\n',
      at: 'STATEMENT/aug_assignment@1:4',
      steps: ['use:x', '!', 'use:g', '!', 'use:x', '!', 'call:1:9:x', '!', 'def:x'],
    },
    {
      title: 'an augmented attribute: load, operator and store collapse',
      source: 'def f(o):\n    o.n += 1\n',
      at: 'STATEMENT/aug_assignment@1:4',
      steps: ['use:o', '!'],
    },
    {
      title: 'an augmented subscript',
      source: 'def f(d, k, v):\n    d[k] += v\n',
      at: 'STATEMENT/aug_assignment@1:4',
      steps: ['use:d', '!', 'use:k', '!', 'use:v', '!'],
    },
    {
      title: 'an annotated assignment: the annotation is never read',
      source: 'def f(T, v):\n    x: T = v\n',
      at: 'STATEMENT/ann_assignment@1:4',
      steps: ['use:v', '!', 'def:x'],
    },
    {
      title: 'an annotation with no value binds nothing',
      source: 'def f(T):\n    x: T\n',
      at: 'STATEMENT/ann_assignment@1:4',
      steps: [],
    },
    {
      title: 'an annotated attribute with no value reads its object',
      source: 'def f(o, T):\n    o.a: T\n',
      at: 'STATEMENT/ann_assignment@1:4',
      steps: ['use:o', '!'],
    },
    {
      title: 'a del of a name, an attribute and a subscript',
      source: 'def f(x, o, d, k):\n    del x, o.a, d[k]\n',
      at: 'STATEMENT/delete@1:4',
      steps: ['!', 'kill:x', 'use:o', '!', 'use:d', '!', 'use:k', '!'],
    },
    {
      title: 'a del of a parenthesized tuple',
      source: 'def f(x, y):\n    del (x, y)\n',
      at: 'STATEMENT/delete@1:4',
      steps: ['!', 'kill:x', '!', 'kill:y'],
    },
    {
      title: 'from-import: the import, then each name',
      source: 'def f():\n    from p import a as b, c\n',
      at: 'IMPORT@1:4',
      steps: ['!', 'def:b', '!', 'def:c'],
    },
    {
      title: 'a dotted import binds its first part',
      source: 'def f():\n    import a.b.c\n',
      at: 'IMPORT@1:4',
      steps: ['!', 'def:a'],
    },
    {
      title: 'a dotted import with an alias binds the alias',
      source: 'def f():\n    import a.b as d\n',
      at: 'IMPORT@1:4',
      steps: ['!', 'def:d'],
    },
    {
      title: 'an expression statement of two expressions',
      source: 'def f(a, b):\n    a, b\n',
      at: 'STATEMENT/expression@1:4',
      steps: ['use:a', '!', 'use:b', '!'],
    },
    {
      title: 'a non-local name gives no use or def',
      source: 'def f():\n    global x\n    x = y\n',
      at: 'STATEMENT/assignment@2:4',
      steps: ['!'],
    },
  ]);
});

describe('expressions', () => {
  check([
    {
      title: 'or: the right operand is conditional',
      source: 'def f(a, b):\n    y = a or (x := b)\n',
      at: 'STATEMENT/assignment@1:4',
      steps: ['use:a', '!', 'use:b', '!', 'may:x', 'def:y'],
    },
    {
      title: 'and of three: a raise after each operand but the last',
      source: 'def f(a, b, c):\n    y = a and b and (x := c)\n',
      at: 'STATEMENT/assignment@1:4',
      steps: ['use:a', '!', 'use:b', '!', 'use:c', '!', 'may:x', 'def:y'],
    },
    {
      title: 'a walrus in the first operand is definite, also under an outer operator',
      source: 'def f(a, b, c):\n    y = ((x := a) or (z := b)) and c\n',
      at: 'STATEMENT/assignment@1:4',
      steps: ['use:a', '!', 'def:x', '!', 'use:b', '!', 'may:z', '!', 'use:c', '!', 'def:y'],
    },
    {
      title: 'a chained comparison: the second comparand is not conditional',
      source: 'def f(a, b, c):\n    y = a < (x := b) < c\n',
      at: 'STATEMENT/assignment@1:4',
      steps: ['use:a', '!', 'use:b', '!', 'def:x', '!', 'use:c', '!', 'def:y'],
    },
    {
      title: 'keyword arguments written before a * argument run after it',
      source: 'def f(g, a, b):\n    g(k=b, *a)\n',
      at: 'STATEMENT/expression@1:4',
      steps: ['use:g', '!', 'use:a', '!', 'use:b', '!', 'call:1:4:b', '!'],
    },
    {
      title: 'a call whose callee is a call gets no call event of its own',
      source: 'def f(g, a, b):\n    g(a)(b)\n',
      at: 'STATEMENT/expression@1:4',
      steps: ['use:g', '!', 'use:a', '!', 'call:1:4:a', '!', 'use:b', '!'],
    },
    {
      title: 'a method call',
      source: 'def f(o, a):\n    o.m(a)\n',
      at: 'STATEMENT/expression@1:4',
      steps: ['use:o', '!', 'use:a', '!', 'call:1:4:a', '!'],
    },
    {
      title: 'a starred element in a list display',
      source: 'def f(a, b):\n    y = [*a, b]\n',
      at: 'STATEMENT/assignment@1:4',
      steps: ['use:a', '!', 'use:b', '!', 'def:y'],
    },
    {
      title: 'a ternary evaluates its test first; its arms are conditional',
      source: 'def f(a, b, c):\n    y = (x := a) if c else b\n',
      at: 'STATEMENT/assignment@1:4',
      steps: ['use:c', '!', 'use:a', '!', 'may:x', 'use:b', '!', 'def:y'],
    },
    {
      title: "a walrus in a ternary's test is definite",
      source: 'def f(a, b, c):\n    y = a if (x := c) else b\n',
      at: 'STATEMENT/assignment@1:4',
      steps: ['use:c', '!', 'def:x', '!', 'use:a', '!', 'use:b', '!', 'def:y'],
    },
    {
      title: 'a chained comparison: later comparands are conditional',
      source: 'def f(a, b, c):\n    y = a < b < (x := c)\n',
      at: 'STATEMENT/assignment@1:4',
      steps: ['use:a', '!', 'use:b', '!', 'use:c', '!', 'may:x', '!', 'def:y'],
    },
    {
      title: 'a dict display: the pairs before a ** are built before it',
      source: 'def f(a, b, c):\n    y = {a: b, **(w := c)}\n',
      at: 'STATEMENT/assignment@1:4',
      steps: ['use:a', '!', 'use:b', '!', 'use:c', '!', 'def:w', '!', 'def:y'],
    },
    {
      title: 'a dict display: a pair after a ** is built after it',
      source: 'def f(a, b, c):\n    y = {**c, (w := a): b}\n',
      at: 'STATEMENT/assignment@1:4',
      steps: ['use:c', '!', 'use:a', '!', 'def:w', 'use:b', '!', 'def:y'],
    },
    {
      title: 'a list display does not raise; its walrus is definite',
      source: 'def f(a, b):\n    y = [a, (x := b)]\n',
      at: 'STATEMENT/assignment@1:4',
      steps: ['use:a', '!', 'use:b', '!', 'def:x', 'def:y'],
    },
    {
      title: 'a set display hashes',
      source: 'def f(a):\n    y = {a}\n',
      at: 'STATEMENT/assignment@1:4',
      steps: ['use:a', '!', 'def:y'],
    },
    {
      title: 'a call with * and ** arguments',
      source: 'def f(g, a, k):\n    g(*a, **k)\n',
      at: 'STATEMENT/expression@1:4',
      steps: ['use:g', '!', 'use:a', '!', 'use:k', '!', 'call:1:4:', '!'],
    },
    {
      title: 'a nested call and keyword arguments: only bare names are call args',
      source: 'def f(g, h, a, b, c):\n    g(h(a), k=b, j=c.d)\n',
      at: 'STATEMENT/expression@1:4',
      steps: [
        'use:g',
        '!',
        'use:h',
        '!',
        'use:a',
        '!',
        'call:1:6:a',
        '!',
        'use:b',
        '!',
        'use:c',
        '!',
        'call:1:4:b',
        '!',
      ],
    },
    {
      title: 'a call argument that is not a local is still a call arg',
      source: 'def f(g):\n    y = g(j)\n',
      at: 'STATEMENT/assignment@1:4',
      steps: ['use:g', '!', 'call:1:8:j', '!', 'def:y'],
    },
    {
      title: 'an attribute chain: never two raises in a row',
      source: 'def f(a):\n    y = a.b.c\n',
      at: 'STATEMENT/assignment@1:4',
      steps: ['use:a', '!', 'def:y'],
    },
    {
      title: 'a slice',
      source: 'def f(a, b, c):\n    y = a[b:c]\n',
      at: 'STATEMENT/assignment@1:4',
      steps: ['use:a', '!', 'use:b', '!', 'use:c', '!', 'def:y'],
    },
    {
      title: 'unary and binary operators',
      source: 'def f(a, b):\n    y = -a + b\n',
      at: 'STATEMENT/assignment@1:4',
      steps: ['use:a', '!', 'use:b', '!', 'def:y'],
    },
    {
      title: 'not',
      source: 'def f(a):\n    y = not a\n',
      at: 'STATEMENT/assignment@1:4',
      steps: ['use:a', '!', 'def:y'],
    },
    {
      title: 'await',
      source: 'async def f(a):\n    y = await a\n',
      at: 'STATEMENT/assignment@1:4',
      steps: ['use:a', '!', 'def:y'],
    },
    {
      title: 'yield',
      source: 'def f(a):\n    y = yield a\n',
      at: 'STATEMENT/assignment@1:4',
      steps: ['use:a', '!', 'def:y'],
    },
    {
      title: 'an f-string with a conversion and a nested format spec',
      source: 'def f(a, b):\n    y = f"{a!r:{b}}"\n',
      at: 'STATEMENT/assignment@1:4',
      steps: ['use:a', '!', 'use:b', '!', 'def:y'],
    },
    {
      title: 'strings without interpolation give nothing',
      source: 'def f():\n    y = "s" "t"\n',
      at: 'STATEMENT/assignment@1:4',
      steps: ['def:y'],
    },
  ]);
});

describe('comprehensions, lambdas and generators', () => {
  check([
    {
      title: "a list comprehension: its target is not the function's local",
      source: 'def f(xs, b, g, a):\n    y = [g(a, b) for a in xs if (w := a)]\n',
      at: 'STATEMENT/assignment@1:4',
      steps: ['use:xs', '!', 'may:w', '!', 'use:g', '!', 'use:b', '!', 'call:1:9:b', '!', 'def:y'],
    },
    {
      title: "a comprehension's first iterable reads the function's name of its target",
      source: 'def f(a, g):\n    y = [g(a) for a in g(a)]\n',
      at: 'STATEMENT/assignment@1:4',
      steps: [
        'use:g',
        '!',
        'use:a',
        '!',
        'call:1:23:a',
        '!',
        'use:g',
        '!',
        'call:1:9:',
        '!',
        'def:y',
      ],
    },
    {
      title: "a comprehension's first iterable, the target read only there",
      source: 'def f(h, x):\n    y = [x for x in h(x)]\n',
      at: 'STATEMENT/assignment@1:4',
      steps: ['use:h', '!', 'use:x', '!', 'call:1:20:x', '!', 'def:y'],
    },
    {
      title: "a generator expression's first iterable runs now, its call too",
      source: 'def f(g, h, b):\n    y = (g(a) for a in h(b))\n',
      at: 'STATEMENT/assignment@1:4',
      steps: ['use:h', '!', 'use:b', '!', 'call:1:23:b', '!', 'def:y'],
    },
    {
      title: 'a deferred call lists only its local arguments',
      source: 'def f(a, h):\n    g = lambda: h(a, j)\n',
      at: 'STATEMENT/assignment@1:4',
      steps: ['!', 'def:g'],
      deferred: ['1:16:a'],
    },
    {
      title: 'deferred calls in pre-order',
      source: 'def f(a, h, k):\n    g = lambda: h(k(a), a)\n',
      at: 'STATEMENT/assignment@1:4',
      steps: ['!', 'def:g'],
      deferred: ['1:16:a', '1:18:a'],
    },
    {
      title: "a walrus in a lambda's default binds the function's name",
      source: 'def f():\n    g = lambda p=(zz := 1): p\n',
      at: 'STATEMENT/assignment@1:4',
      steps: ['def:zz', '!', 'def:g'],
    },
    {
      title: "a comprehension's target is no call arg even when it is not a local",
      source: 'def f(xs, g):\n    y = [g(i) for i in xs]\n',
      at: 'STATEMENT/assignment@1:4',
      steps: ['use:xs', '!', 'use:g', '!', 'call:1:9:', '!', 'def:y'],
    },
    {
      title: 'a dict comprehension hashes its key; a later for clause sees earlier targets',
      source: 'def f(xs, a, b):\n    y = {a: b for a in xs for b in a}\n',
      at: 'STATEMENT/assignment@1:4',
      steps: ['use:xs', '!', 'def:y'],
    },
    {
      title: 'a generator expression: only its first iterable runs now',
      source: 'def f(xs, b, a, g, h):\n    y = list(g(a) for a in xs if h(b))\n',
      at: 'STATEMENT/assignment@1:4',
      steps: ['!', 'use:xs', '!', 'call:1:8:', '!', 'def:y'],
      deferred: ['1:33:b'],
    },
    {
      title: "a lambda: defaults now, the body's calls deferred",
      source: 'def f(a, h, s):\n    g = lambda q, r=a: h(q, a, s)\n',
      at: 'STATEMENT/assignment@1:4',
      steps: ['use:a', '!', 'def:g'],
      deferred: ['1:23:a,s'],
    },
    {
      title: "a walrus inside a lambda binds the lambda's name",
      source: 'def f(h, s):\n    g = lambda: h((s := 1), s)\n',
      at: 'STATEMENT/assignment@1:4',
      steps: ['!', 'def:g'],
    },
    {
      title: 'a comprehension inside a lambda binds its targets',
      source: 'def f(a, h, s, t):\n    g = lambda: [h(a, s) for a in t]\n',
      at: 'STATEMENT/assignment@1:4',
      steps: ['!', 'def:g'],
      deferred: ['1:17:s'],
    },
    {
      title: 'a lambda as a call argument',
      source: 'def f(g, h, a):\n    g(lambda: h(a))\n',
      at: 'STATEMENT/expression@1:4',
      steps: ['use:g', '!', 'call:1:4:', '!'],
      deferred: ['1:14:a'],
    },
    {
      title: 'a deferred call with no local argument is not listed',
      source: 'def f(h):\n    g = lambda: h(j)\n',
      at: 'STATEMENT/assignment@1:4',
      steps: ['!', 'def:g'],
    },
    {
      // N2 (decision 350): was deferred [] (a nested def was read with no call events). Now
      // ['1:20:a']: CPython makes the lambda when the def statement runs, in f's scope, so h(a) is
      // a CALL of f whose time is unknown, as any lambda's in f.
      title: "a lambda in a nested def's default: its body's calls deferred, as any lambda's",
      source: 'def f(a, h):\n    def g(p=lambda: h(a)):\n        pass\n',
      at: 'STATEMENT/def@1:4',
      steps: ['!', 'def:g'],
      deferred: ['1:20:a'],
    },
  ]);
});

describe('compound headers', () => {
  check([
    {
      title: 'an if condition with a walrus',
      source: 'def f(a, b):\n    if (x := a):\n        pass\n    elif b:\n        pass\n',
      at: 'CONTROL_STRUCTURE/IF@1:4',
      steps: ['use:a', '!', 'def:x', '!'],
    },
    {
      title: 'an elif condition',
      source: 'def f(a, b):\n    if (x := a):\n        pass\n    elif b:\n        pass\n',
      at: 'CONTROL_STRUCTURE/IF@3:4',
      steps: ['use:b', '!'],
    },
    {
      title: 'a while condition',
      source: 'def f(a, b):\n    while a < b:\n        pass\n',
      at: 'CONTROL_STRUCTURE/WHILE@1:4',
      steps: ['use:a', '!', 'use:b', '!'],
    },
    {
      title: 'a for over a call',
      source: 'def f(g, a):\n    for k in g(a):\n        pass\n',
      at: 'CONTROL_STRUCTURE/FOR@1:4',
      entry: ['use:g', '!', 'use:a', '!', 'call:1:13:a', '!'],
      steps: ['!', 'def:k'],
    },
    {
      title: 'a for with a tuple target',
      source: 'def f(xs):\n    for a, b in xs:\n        pass\n',
      at: 'CONTROL_STRUCTURE/FOR@1:4',
      entry: ['use:xs', '!'],
      steps: ['!', 'def:a', 'def:b'],
    },
    {
      title: 'a with and no as-target',
      source: 'def f(a):\n    with a:\n        pass\n',
      at: 'CONTROL_STRUCTURE/WITH@1:4',
      steps: ['use:a', '!'],
    },
    {
      title: 'a try header reads nothing',
      source: 'def f(a):\n    try:\n        pass\n    finally:\n        pass\n',
      at: 'CONTROL_STRUCTURE/TRY@1:4',
      steps: [],
    },
    {
      title: 'a finally header reads nothing',
      source: 'def f(a):\n    try:\n        pass\n    finally:\n        pass\n',
      at: 'CONTROL_STRUCTURE/FINALLY@3:4',
      steps: [],
    },
    {
      title: 'an except with a type tuple and a name',
      source:
        'def f(E):\n    try:\n        pass\n    except (E, ValueError) as e:\n        pass\n    except:\n        raise\n',
      at: 'CONTROL_STRUCTURE/CATCH@3:4',
      steps: ['use:E', '!', 'def:e'],
    },
    {
      title: 'a bare except',
      source:
        'def f(E):\n    try:\n        pass\n    except (E, ValueError) as e:\n        pass\n    except:\n        raise\n',
      at: 'CONTROL_STRUCTURE/CATCH@5:4',
      steps: [],
    },
    {
      title: 'a bare raise',
      source:
        'def f(E):\n    try:\n        pass\n    except (E, ValueError) as e:\n        pass\n    except:\n        raise\n',
      at: 'CONTROL_STRUCTURE/THROW@6:8',
      steps: ['!'],
    },
  ]);
});

const MATCH = [
  'def f(s, K, v):',
  '    match s:',
  '        case K(a=[p, *r]) | {"k": p, **r} if p > v:',
  '            pass',
  '        case K.X:',
  '            pass',
  '        case [q] as t:',
  '            pass',
  '        case 1 | None:',
  '            pass',
  '        case _:',
  '            pass',
  '',
].join('\n');

describe('post-implementation gap tests (the corpus check against the oracle)', () => {
  check([
    {
      title:
        'sabotage gap: the pairs before a ** are built before it, so the first raise precedes its walrus',
      source: 'def f():\n    y = {(x := 1): 2, **(w := 3)}\n',
      at: 'STATEMENT/assignment@1:4',
      steps: ['def:x', '!', 'def:w', '!', 'def:y'],
    },
    {
      title: 'sabotage gap: matching an except type raises after a walrus in it',
      source: 'def f(E):\n    try:\n        pass\n    except (x := E):\n        pass\n',
      at: 'CONTROL_STRUCTURE/CATCH@3:4',
      steps: ['use:E', '!', 'def:x', '!'],
    },
    {
      title: 'sabotage gap: a walrus in a lambda nested in deferred code binds that lambda',
      source: 'def f(h, s):\n    g = lambda: lambda: h((s := 1), s)\n',
      at: 'STATEMENT/assignment@1:4',
      steps: ['!', 'def:g'],
    },
    {
      title: "a lambda inside a comprehension: the comprehension's target is bound in its body",
      source: 'def f(a, h, xs, s):\n    y = [lambda: h(a, s) for a in xs]\n',
      at: 'STATEMENT/assignment@1:4',
      steps: ['use:xs', '!', 'def:y'],
      deferred: ['1:17:s'],
    },
    {
      title: 'a backslash continuation inside a ternary is no operand',
      source: 'def f(a, b, c):\n    y = (x := a) \\\n        if c else b\n',
      at: 'STATEMENT/assignment@1:4',
      steps: ['use:c', '!', 'use:a', '!', 'may:x', 'use:b', '!', 'def:y'],
    },
    {
      title: 'a backslash continuation inside a binary operator is no operand',
      source: 'def f(b):\n    y = "%s" \\\n        % b\n',
      at: 'STATEMENT/assignment@1:4',
      steps: ['use:b', '!', 'def:y'],
    },
    {
      title: 'a match on two subjects reads both',
      source: 'def f(a, b):\n    match a, b:\n        case x, y:\n            pass\n',
      at: 'CONTROL_STRUCTURE/MATCH@1:4',
      steps: ['use:a', '!', 'use:b', '!'],
    },
    {
      title: 'a case of two patterns is a sequence pattern',
      source: 'def f(a, b):\n    match a, b:\n        case x, y:\n            pass\n',
      at: 'CONTROL_STRUCTURE/CASE@2:8',
      steps: ['!', 'def:x', 'def:y'],
    },
  ]);
});

const LAZY = [
  'def f(xs):',
  '    d = 1',
  '    g = ((d := x) for x in xs)',
  '    d = 2',
  '    next(g)',
  '    use(d)',
  '',
].join('\n');

describe("decision 277: a walrus in a generator expression's lazy part drops the name", () => {
  it('leaves the name out of the locals', async () => {
    expect(await localsOf(LAZY)).toEqual(['g', 'xs']);
  });

  check([
    {
      title: 'no def from the first assignment: a store to a name outside the analysis raises',
      source: LAZY,
      at: 'STATEMENT/assignment@1:4',
      steps: ['!'],
    },
    {
      title: 'the generator: its first iterable runs now; its walrus gives no event',
      source: LAZY,
      at: 'STATEMENT/assignment@2:4',
      steps: ['use:xs', '!', 'def:g'],
    },
    {
      title: 'no def from the second assignment: a store to a name outside the analysis raises',
      source: LAZY,
      at: 'STATEMENT/assignment@3:4',
      steps: ['!'],
    },
    {
      title: 'running the generator',
      source: LAZY,
      at: 'STATEMENT/expression@4:4',
      steps: ['!', 'use:g', '!', 'call:4:4:g', '!'],
    },
    {
      title: 'no use of the name; it is still a call arg (the sparse rule shadows it in L4b)',
      source: LAZY,
      at: 'STATEMENT/expression@5:4',
      steps: ['!', 'call:5:4:d', '!'],
    },
  ]);

  it("keeps an eager comprehension's walrus and a first iterable's as locals", async () => {
    expect(await localsOf('def f(xs):\n    y = [(d := x) for x in xs]\n    return d\n')).toEqual([
      'd',
      'xs',
      'y',
    ]);
  });
});

describe('match', () => {
  check([
    {
      title: 'the subject',
      source: MATCH,
      at: 'CONTROL_STRUCTURE/MATCH@1:4',
      steps: ['use:s', '!'],
    },
    {
      title: 'a union of a class and a mapping pattern with a guard: captures once, then the guard',
      source: MATCH,
      at: 'CONTROL_STRUCTURE/CASE@2:8',
      steps: ['use:K', '!', 'def:p', 'def:r', 'use:p', '!', 'use:v', '!'],
    },
    {
      title: 'a dotted value pattern',
      source: MATCH,
      at: 'CONTROL_STRUCTURE/CASE@4:8',
      steps: ['use:K', '!'],
    },
    {
      title: 'a sequence pattern under an as: inner capture first',
      source: MATCH,
      at: 'CONTROL_STRUCTURE/CASE@6:8',
      steps: ['!', 'def:q', 'def:t'],
    },
    {
      title: 'a literal or None',
      source: MATCH,
      at: 'CONTROL_STRUCTURE/CASE@8:8',
      steps: ['!'],
    },
    { title: 'the wildcard', source: MATCH, at: 'CONTROL_STRUCTURE/CASE@10:8', steps: [] },
    {
      title: 'None alone',
      source:
        'def f(s):\n    match s:\n        case None:\n            pass\n        case z:\n            pass\n',
      at: 'CONTROL_STRUCTURE/CASE@2:8',
      steps: ['!'],
    },
    {
      title: 'a capture alone',
      source:
        'def f(s):\n    match s:\n        case None:\n            pass\n        case z:\n            pass\n',
      at: 'CONTROL_STRUCTURE/CASE@4:8',
      steps: ['def:z'],
    },
    {
      title: 'a mapping pattern: its checks, its keys, then its value patterns',
      source:
        'def f(s, A, B, C, D):\n    match s:\n        case {A.a: B.b, C.c: D.d}:\n            pass\n',
      at: 'CONTROL_STRUCTURE/CASE@2:8',
      steps: ['!', 'use:A', '!', 'use:C', '!', 'use:B', '!', 'use:D', '!'],
    },
  ]);
});

describe('other statements', () => {
  check([
    {
      title: 'assert: a walrus in the message gives no def',
      source: 'def f(a, b):\n    assert a, (x := b)\n',
      at: 'STATEMENT/assert@1:4',
      steps: ['use:a', '!', 'use:b', '!'],
    },
    {
      title: 'raise with a cause',
      source: 'def f(a, b):\n    raise V(a) from b\n',
      at: 'CONTROL_STRUCTURE/THROW@1:4',
      steps: ['!', 'use:a', '!', 'call:1:10:a', '!', 'use:b', '!'],
    },
    {
      title: 'return with a walrus',
      source: 'def f(a):\n    return (x := a)\n',
      at: 'RETURN@1:4',
      steps: ['use:a', '!', 'def:x'],
    },
    {
      // N2: was no call event; @d(a) is CALL of f now, its event at the `@` with its argument a.
      title: 'a decorated nested def: decorators and their call event, defaults, apply, bind',
      source: 'def f(d, a, b, c, h):\n    @d(a)\n    def g(p=b, *, q=c) -> h:\n        return p\n',
      at: 'STATEMENT/def@1:4',
      steps: ['use:d', '!', 'use:a', '!', 'call:1:4:a', '!', 'use:b', '!', 'use:c', '!', 'def:g'],
    },
    {
      // N2: was ['use:d', '!', 'def:g'].
      title: 'a plain decorator: its call event, no arguments',
      source: 'def f(d):\n    @d\n    def g():\n        pass\n',
      at: 'STATEMENT/def@1:4',
      steps: ['use:d', '!', 'call:1:4:', '!', 'def:g'],
    },
    {
      title: "N2: a call in a nested def's default is a call event",
      source: 'def f(h, b):\n    def g(p=h(b)):\n        pass\n',
      at: 'STATEMENT/def@1:4',
      steps: ['use:h', '!', 'use:b', '!', 'call:1:12:b', '!', 'def:g'],
    },
    {
      title:
        "N2: a call in a nested class's bases is a call event, after the body function is made",
      source: 'def f(mk, B):\n    class C(mk(B)):\n        pass\n',
      at: 'STATEMENT/class@1:4',
      steps: ['!', 'use:mk', '!', 'use:B', '!', 'call:1:12:B', '!', 'def:C'],
    },
    {
      title: "N2: a call in a decorator's arguments is its own event, before the decorator's",
      source: 'def f(d, k, a):\n    @d(k(a))\n    def g():\n        pass\n',
      at: 'STATEMENT/def@1:4',
      steps: [
        'use:d',
        '!',
        'use:k',
        '!',
        'use:a',
        '!',
        'call:1:7:a',
        '!',
        'call:1:4:',
        '!',
        'def:g',
      ],
    },
    {
      // Decision 350c (controller answer C7): was at RED ['use:h', '!', 'use:x', '!', 'use:a', '!',
      // 'call:1:4:a', '!', 'def:k'], h(x) with no CALL. CPython calls h(x) first, then loads .g, loads a
      // and calls .g(a), all in f when the def statement runs: h(x) is a CALL of f with its event.
      title: "N2: a call in a decorator's callee part is its own event, before the decorator's",
      source: 'def f(h, x, a):\n    @h(x).g(a)\n    def k():\n        pass\n',
      at: 'STATEMENT/def@1:4',
      steps: [
        'use:h',
        '!',
        'use:x',
        '!',
        'call:1:5:x',
        '!',
        'use:a',
        '!',
        'call:1:4:a',
        '!',
        'def:k',
      ],
    },
    {
      // Decision 350c (controller answer C7): was at RED ['use:d', '!', 'use:i', '!', 'def:g'], i(0)
      // with no CALL. CPython calls i(0) in f when the def statement runs, so it is a CALL of f with its
      // event. The subscript decorator itself is no CALL (its callee is computed: BMO-200), so applying
      // it gives no event.
      title: 'N2: a call inside a decorator that is no CALL is a call event; the decorator is not',
      source: 'def f(d, i):\n    @d[i(0)]\n    def g():\n        pass\n',
      at: 'STATEMENT/def@1:4',
      steps: ['use:d', '!', 'use:i', '!', 'call:1:7:', '!', 'def:g'],
    },
    {
      // Round two (reviewer B, kind 1), decision 350c: CPython evaluates the plain decorator h(x).g
      // first (h(x) called, .g loaded), makes the function, then applies it (CALL 0) and stores k.
      title: "N2: a plain decorator's callee part: h(x)'s event first, the application after",
      source: 'def f(h, x):\n    @h(x).g\n    def k():\n        pass\n',
      at: 'STATEMENT/def@1:4',
      steps: ['use:h', '!', 'use:x', '!', 'call:1:5:x', '!', 'call:1:4:', '!', 'def:k'],
    },
    {
      // Round two (reviewer B, kind 2): a type parameter's bound is lazy (PEP 695), so the def
      // statement runs nothing of it: no use of a, no event for tb(a) (C4 Q2); only the creation
      // raise and the store.
      title: "N2: a type parameter's bound gives no event",
      source: 'def f(a):\n    def g[T: tb(a)]():\n        pass\n',
      at: 'STATEMENT/def@1:4',
      steps: ['!', 'def:g'],
    },
    {
      title: 'an undecorated nested def with a default',
      source: 'def f(b):\n    def g(p=b):\n        pass\n',
      at: 'STATEMENT/def@1:4',
      steps: ['use:b', '!', 'def:g'],
    },
    {
      title: 'a nested class: created first, then bases, keywords, the body runs, bind',
      source: 'def f(B, M, ks):\n    class C(B, metaclass=M, **ks):\n        x = 1\n',
      at: 'STATEMENT/class@1:4',
      steps: ['!', 'use:B', '!', 'use:M', '!', 'use:ks', '!', 'def:C'],
    },
    {
      // N2 (decision 350): was ['use:d', '!', 'use:B', '!', 'def:C']. Now the decorator's call
      // event: CPython loads d, builds the class from its bases, then calls d(C), then stores C.
      title: 'a decorated nested class',
      source: 'def f(d, B):\n    @d\n    class C(B):\n        pass\n',
      at: 'STATEMENT/class@1:4',
      steps: ['use:d', '!', 'use:B', '!', 'call:1:4:', '!', 'def:C'],
    },
    {
      title: "a nested def's body is not read",
      source: 'def f(a, x):\n    def g():\n        x = a\n    class C:\n        x = a\n',
      at: 'STATEMENT/def@1:4',
      steps: ['!', 'def:g'],
    },
    {
      title: "a nested class's body is not read; it runs",
      source: 'def f(a, x):\n    def g():\n        x = a\n    class C:\n        x = a\n',
      at: 'STATEMENT/class@3:4',
      steps: ['!', 'def:C'],
    },
    {
      title: "a walrus in a nested def's default",
      source: 'def f():\n    def g(p=(zz := 1)):\n        pass\n',
      at: 'STATEMENT/def@1:4',
      steps: ['def:zz', '!', 'def:g'],
    },
    {
      title: 'a type alias binds its name only',
      source: 'def f(a):\n    type T = a\n',
      at: 'STATEMENT/type_alias@1:4',
      steps: ['!', 'def:T'],
    },
    {
      title: 'a global statement',
      source: 'def f():\n    global x\n    x = 1\n',
      at: 'STATEMENT/global@1:4',
      steps: [],
    },
  ]);
});

describe('locals', () => {
  it('collects every binding form and leaves out the nested scopes', async () => {
    const source = [
      'def f(a, /, b: int, *c, d=1, e: int = 2, **g):',
      '    h = 1',
      '    i += 1',
      '    j: int',
      '    k: int = 1',
      '    for (l, m) in a:',
      '        pass',
      '    with a as n:',
      '        pass',
      '    try:',
      '        pass',
      '    except E as o:',
      '        pass',
      '    del p',
      '    import q.r',
      '    from s import t as u',
      '    def v(): pass',
      '    class w: pass',
      '    type x = int',
      '    [y := 1 for z in a]',
      '    lambda aa: (bb := aa)',
      '    match a:',
      '        case [cc, *dd] if (ee := 1):',
      '            pass',
      '    ff.gg = 1',
      '    hh[ii] = 1',
      '',
    ].join('\n');
    expect(await localsOf(source)).toEqual(
      [
        'a',
        'b',
        'c',
        'cc',
        'd',
        'dd',
        'e',
        'ee',
        'g',
        'h',
        'i',
        'j',
        'k',
        'l',
        'm',
        'n',
        'o',
        'p',
        'q',
        'u',
        'v',
        'w',
        'x',
        'y',
      ].toSorted(),
    );
  });

  it('drops the names the function declares global or nonlocal', async () => {
    const source = [
      'def outer():',
      '    q = 0',
      '    def f(a):',
      '        global b',
      '        nonlocal q',
      '        b = 1',
      '        q = 2',
      '        c = 3',
      '',
    ].join('\n');
    expect(await localsOf(source)).toEqual(['a', 'c']);
  });

  it('drops a name a nested function declares nonlocal and binds, through a class too', async () => {
    const source = [
      'def f():',
      '    a = 1',
      '    b = 2',
      '    c = 3',
      '    def g():',
      '        nonlocal a, c',
      '        a = 3',
      '        print(c)',
      '        class K:',
      '            def m(self):',
      '                nonlocal b',
      '                b = 4',
      '    return a',
      '',
    ].join('\n');
    expect(await localsOf(source)).toEqual(['c', 'g']);
  });

  it('keeps a name when a function in between binds it', async () => {
    const source = [
      'def f():',
      '    a = 1',
      '    def g():',
      '        a = 2',
      '        def h():',
      '            nonlocal a',
      '            a = 3',
      '',
    ].join('\n');
    expect(await localsOf(source)).toEqual(['a', 'g']);
  });

  it('drops it when the function in between only declares it nonlocal', async () => {
    const source = [
      'def f():',
      '    a = 1',
      '    def g():',
      '        nonlocal a',
      '        def h():',
      '            nonlocal a',
      '            a = 3',
      '',
    ].join('\n');
    expect(await localsOf(source)).toEqual(['g']);
  });

  it('keeps a name a nested function declares global', async () => {
    const source = 'def f():\n    a = 1\n    def g():\n        global a\n        a = 2\n';
    expect(await localsOf(source)).toEqual(['a', 'g']);
  });

  it('drops names a nested function rebinds by augmented assignment or del', async () => {
    const source = [
      'def f():',
      '    a = 1',
      '    b = 2',
      '    def g():',
      '        nonlocal a, b',
      '        a += 1',
      '        del b',
      '',
    ].join('\n');
    expect(await localsOf(source)).toEqual(['g']);
  });

  it('keeps a name a function in between has as a parameter', async () => {
    const source = [
      'def f():',
      '    a = 1',
      '    def g(a):',
      '        def h():',
      '            nonlocal a',
      '            a = 3',
      '',
    ].join('\n');
    expect(await localsOf(source)).toEqual(['a', 'g']);
  });

  it('lets no class in between intercept, even one binding the name', async () => {
    const direct = [
      'def f():',
      '    b = 1',
      '    class K:',
      '        b = 2',
      '        def m(self):',
      '            nonlocal b',
      '            b = 3',
      '',
    ].join('\n');
    expect(await localsOf(direct)).toEqual(['K']);
    const deeper = [
      'def f():',
      '    b = 1',
      '    def g():',
      '        class K:',
      '            b = 0',
      '            def m(self):',
      '                nonlocal b',
      '                b = 2',
      '',
    ].join('\n');
    expect(await localsOf(deeper)).toEqual(['g']);
  });

  it('drops a name a nested class body declares nonlocal and binds', async () => {
    const source =
      'def f():\n    a = 1\n    class C:\n        nonlocal a\n        a = 2\n    return a\n';
    expect(await localsOf(source)).toEqual(['C']);
  });

  it("counts a walrus in a nested def's default, a lambda's default and a class's bases", async () => {
    const source = [
      'def f(B):',
      '    def g(p=(zz := 1)):',
      '        pass',
      '    class K((yy := B)):',
      '        pass',
      '    h = lambda q=(xx := 2): q',
      '',
    ].join('\n');
    expect(await localsOf(source)).toEqual(['B', 'K', 'g', 'h', 'xx', 'yy', 'zz']);
  });

  it("counts a walrus in a nested def's annotations", async () => {
    const source = 'def f():\n    def g(p: (zz := int)) -> (ww := int):\n        pass\n';
    expect(await localsOf(source)).toEqual(['g', 'ww', 'zz']);
  });

  it('leaves out type parameters', async () => {
    expect(await localsOf('def f[T](a: T):\n    b = a\n')).toEqual(['a', 'b']);
  });

  it('reads a decorated definition, and nothing else', async () => {
    await withTree('@d\ndef f(a):\n    b = a\nclass C:\n    pass\n', (root) => {
      const decorated = root.namedChildren.find((n) => n.type === 'decorated_definition');
      if (decorated === undefined) throw new Error('no decorated definition');
      expect([...(pythonFlow.locals(decorated) ?? [])].toSorted()).toEqual(['a', 'b']);
      expect(pythonFlow.locals(find(root, 'class_definition', 'C'))).toBeUndefined();
      expect(pythonFlow.locals(root)).toBeUndefined();
    });
  });
});

describe('handlerName (L4b.1, controller decision 281)', () => {
  const SOURCE = [
    'try:',
    '    pass',
    'except E as e:',
    '    pass',
    'except (A, B) as g:',
    '    pass',
    'except E:',
    '    pass',
    'except:',
    '    pass',
    'try:',
    '    pass',
    'except* E as eg:',
    '    pass',
    'try:',
    '    pass',
    'except E:',
    '    with g() as w:',
    '        pass',
    '',
  ].join('\n');

  it('names each except clause by its as name, and nothing else', async () => {
    const got = await withTree(SOURCE, (root) => {
      const clauses: SyntaxNode[] = [];
      const withItems: SyntaxNode[] = [];
      const stack = [root];
      for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
        if (node.type === 'except_clause') clauses.push(node);
        // A with item's `value` is an as_pattern too: it is no except clause (sabotage gap).
        if (node.type === 'with_item') withItems.push(node);
        stack.push(...node.namedChildren.toReversed());
      }
      const tries = root.namedChildren.filter((node) => node.type === 'try_statement');
      return {
        clauses: clauses.map((clause) => pythonFlow.handlerName(clause) ?? null),
        others: [...tries, root, ...withItems].map((node) => pythonFlow.handlerName(node) ?? null),
      };
    });
    expect(got).toEqual({
      clauses: ['e', 'g', null, null, 'eg', null],
      others: [null, null, null, null, null],
    });
  });
});

/** Events with tagged raises rendered (decision 282): `!x` has `unbound` x, `!` none. */
const tagged = (events: readonly FlowEvent[]): string[] =>
  events.map((e, k) =>
    e.kind === 'raise'
      ? e.unbound === undefined
        ? '!'
        : `!${e.unbound}`
      : (render([e])[0] ?? `?${k}`),
  );

async function tags(source: string, at: string): Promise<{ entry: string[]; steps: string[] }> {
  return withTree(source, (root) => {
    const fn = find(root, 'function_definition', 'f');
    const locals = pythonFlow.locals(fn);
    const body = fn.childForFieldName('body');
    if (locals === undefined || body === null) throw new Error('no locals');
    const cfg = buildMethodCfg(body, pythonStatements);
    const node = cfg?.nodes.find((n) => nodeName(n) === at);
    if (node === undefined || !('header' in node)) throw new Error(`no ${at}`);
    const flow = pythonFlow.flow(node.header.node, locals);
    return { entry: tagged(flow.entry), steps: tagged(flow.steps) };
  });
}

describe('tagged raises (decision 282, amending 274 and 275)', () => {
  // `!x`: a raise with `unbound` x (only loading or deleting the local x while unbound can cause it);
  // `!`: any other raise. Hand-derived from the reader's contract: a load that gives a use, and a del
  // that gives a kill, raise tagged; two adjacent raises are one, tagged only when both share the name.
  it.each([
    [
      'a local loaded in a display is tagged; an attribute store after a load is not',
      'def f(obj, z):\n    y, obj.a = z, 2\n',
      'STATEMENT/assignment@1:4',
      [],
      ['use:z', '!z', 'def:y', 'use:obj', '!'],
    ],
    [
      'del of a local is tagged',
      'def f(x):\n    del x\n',
      'STATEMENT/delete@1:4',
      [],
      ['!x', 'kill:x'],
    ],
    [
      'del of a name that is not a local is not',
      'def f(x):\n    global g\n    del x, g\n',
      'STATEMENT/delete@2:4',
      [],
      ['!x', 'kill:x', '!'],
    ],
    [
      'a tagged raise merged with the operator after it is not tagged',
      'def f(x):\n    return x + 1\n',
      'RETURN@1:4',
      [],
      ['use:x', '!'],
    ],
    [
      'a raise merged with a del after it is not tagged',
      'def f(a, x):\n    del a.b, x\n',
      'STATEMENT/delete@1:4',
      [],
      ['use:a', '!', 'kill:x'],
    ],
    [
      "a call's local callee and argument are tagged, the call is not",
      'def f(g, x):\n    g(x)\n',
      'STATEMENT/expression@1:4',
      [],
      ['use:g', '!g', 'use:x', '!x', 'call:1:4:x', '!'],
    ],
    ['a global load is not tagged', 'def f():\n    return g\n', 'RETURN@1:4', [], ['!']],
    [
      "a FOR's iterable merges with iter(), and next() is not tagged",
      'def f(xs):\n    for i in xs:\n        pass\n',
      'CONTROL_STRUCTURE/FOR@1:4',
      ['use:xs', '!'],
      ['!', 'def:i'],
    ],
  ])('%s', async (_title, source, at, entry, steps) => {
    expect(await tags(source, at)).toEqual({ entry, steps });
  });
});

// L4b.2 (decision 281 Q-B (b) and Q-C): the names Pass B's sparse rule needs about one top-level
// function, by CPython's symtable rules (hand-derived):
// - locals: its parameters and every name its body binds (an import, a walrus anywhere in it, a
//   comprehension's walrus included), less the names it declares global;
// - rebound: the parameters its body binds again (assignment, augmented assignment, del, a for, with,
//   except or import target, a walrus) or a nested scope writes as nonlocal;
// - writtenGlobals: the names it declares global and binds.
const lines = (...rows: string[]) => `${rows.join('\n')}\n`;

/** pythonFunctionNames of function `f`, each set sorted. */
async function namesOf(source: string): Promise<Record<string, string[]>> {
  return withTree(source, (root) => {
    const names = pythonFunctionNames(find(root, 'function_definition', 'f'));
    if (names === undefined) throw new Error('no names for f');
    return {
      locals: [...names.locals].toSorted(),
      rebound: [...names.rebound].toSorted(),
      writtenGlobals: [...names.writtenGlobals].toSorted(),
    };
  });
}
describe('pythonFunctionNames (L4b.2)', () => {
  it('locals, rebound parameters and written globals of one function', async () => {
    expect(
      await namesOf(
        lines(
          'def f(a, b, c, d, *e, f2=1, **g):',
          '    global G, H',
          '    import os',
          '    b = 1',
          '    G = 2',
          '    x = 3',
          '    def inner():',
          '        nonlocal c',
          '        c = 4',
          '    def reader():',
          '        return d',
          '    if (w := 5):',
          '        pass',
          '    ys = [(y := v) for v in a]',
          '    print(H, e, g)',
        ),
      ),
    ).toEqual({
      locals: ['a', 'b', 'c', 'd', 'e', 'f2', 'g', 'inner', 'os', 'reader', 'w', 'x', 'y', 'ys'],
      rebound: ['b', 'c'],
      writtenGlobals: ['G'],
    });
  });

  it('every binding form rebinds a parameter', async () => {
    expect(
      await namesOf(
        lines(
          'def f(a, b, c, d, e, f2, g, h):',
          '    a += 1',
          '    del b',
          '    for c in []:',
          '        pass',
          '    with k() as d:',
          '        pass',
          '    try:',
          '        pass',
          '    except E as e:',
          '        pass',
          '    import f2',
          '    from m import g',
          '    (h := 1)',
        ),
      ),
    ).toMatchObject({ rebound: ['a', 'b', 'c', 'd', 'e', 'f2', 'g', 'h'], writtenGlobals: [] });
  });

  it("a name only a lambda, a comprehension or a nested def binds is not the function's", async () => {
    expect(
      await namesOf(
        lines(
          'def f(a):',
          '    k = lambda a, z: z',
          '    m = [a for a in []]',
          '    def inner(a):',
          '        q = a',
          '    class C:',
          '        z = 1',
        ),
      ),
      // Round two (reviewer 1): a nested class body's names are its own; C is f's.
    ).toEqual({ locals: ['C', 'a', 'inner', 'k', 'm'], rebound: [], writtenGlobals: [] });
  });

  // Round two (both reviews): the binding forms the first case leaves out, and nonlocal at depth.
  it('the remaining binding forms rebind a parameter', async () => {
    expect(
      await namesOf(
        lines(
          'def f(a, b, c, d, e, f2, g, h, i):',
          '    a, x = 1, 2',
          '    *b, y = [1, 2]',
          '    c: int = 1',
          '    match 1:',
          '        case d:',
          '            pass',
          '    def e():',
          '        pass',
          '    class f2:',
          '        pass',
          '    from m import x2 as g',
          '    import h.q',
          '    for i, z in []:',
          '        pass',
        ),
      ),
    ).toMatchObject({
      rebound: ['a', 'b', 'c', 'd', 'e', 'f2', 'g', 'h', 'i'],
      writtenGlobals: [],
    });
  });

  it('nonlocal: a write at any depth rebinds; a read does not; a function in between that binds the name intercepts', async () => {
    expect(
      await namesOf(
        lines(
          'def f(a, b, c, d):',
          '    def one():',
          '        def two():',
          '            nonlocal a',
          '            a = 1',
          '    def reader():',
          '        nonlocal b',
          '        return b',
          '    def own(c):',
          '        def inner():',
          '            nonlocal c',
          '            c = 1',
          '    def binds():',
          '        d = 0',
          '        def inner():',
          '            nonlocal d',
          '            d = 1',
        ),
      ),
    ).toMatchObject({ rebound: ['a'] });
  });

  it('a global declared and only read is neither local nor written; each write form counts', async () => {
    expect(
      await namesOf(
        lines(
          'def f(a):',
          '    global R, W1, W2, W3, W4',
          '    print(R)',
          '    W1 += 1',
          '    del W2',
          '    for W3 in a:',
          '        pass',
          '    import W4',
        ),
      ),
    ).toEqual({ locals: ['a'], rebound: [], writtenGlobals: ['W1', 'W2', 'W3', 'W4'] });
  });

  it('a decorated function is read through its decorator; anything else gives undefined', async () => {
    await withTree(lines('@d', 'def f(a):', '    a = 1', 'class K:', '    pass'), (root) => {
      const decorated = root.namedChildren[0];
      if (decorated === undefined) throw new Error('no decorated definition');
      expect(decorated.type).toBe('decorated_definition');
      expect([...(pythonFunctionNames(decorated)?.rebound ?? [])]).toEqual(['a']);
      expect(pythonFunctionNames(find(root, 'class_definition', 'K'))).toBeUndefined();
    });
  });
});

// L5b round two (reviews A and B): where an __exit__'s protection starts. dis of `with open(p) as fh,
// open(q) as h` puts the first range at STORE_FAST fh (after open(p)'s BEFORE_WITH): the steps before it,
// the first item's value and __enter__, propagate past every __exit__. `as (y, z)`: the unpacking's raise
// merges into __enter__'s (nothing between), so onward is that step (use:p, then !, then def:y, def:z).
describe("L5b: a with's onward", () => {
  it('the position just after the first item __enter__ raise; absent for other nodes', async () => {
    const source = `def f(p, q):
    with open(p) as fh, open(q) as h:
        pass
    with p:
        pass
    with p as x, q:
        pass
    with p as (y, z):
        pass
    try:
        pass
    finally:
        pass
`;
    const onward = await withTree(source, (root) => {
      const fn = find(root, 'function_definition', 'f');
      const locals = pythonFlow.locals(fn);
      const body = fn.childForFieldName('body');
      if (locals === undefined || body === null) throw new Error('no f');
      const cfg = buildMethodCfg(body, pythonStatements);
      if (cfg === undefined) throw new Error('no CFG');
      return cfg.nodes.flatMap((node) =>
        'header' in node
          ? [`${nodeName(node)} ${String(pythonFlow.flow(node.header.node, locals).onward)}`]
          : [],
      );
    });
    expect(onward).toEqual([
      'CONTROL_STRUCTURE/WITH@1:4 5',
      'STATEMENT/pass@2:8 undefined',
      'CONTROL_STRUCTURE/WITH@3:4 2',
      'STATEMENT/pass@4:8 undefined',
      'CONTROL_STRUCTURE/WITH@5:4 2',
      'STATEMENT/pass@6:8 undefined',
      'CONTROL_STRUCTURE/WITH@7:4 1',
      'STATEMENT/pass@8:8 undefined',
      'CONTROL_STRUCTURE/TRY@9:4 undefined',
      'STATEMENT/pass@10:8 undefined',
      'CONTROL_STRUCTURE/FINALLY@11:4 undefined',
      'STATEMENT/pass@12:8 undefined',
    ]);
  });
});

// L5c (decision 302): a one-item with written in parentheses, `with (a as x):` or `with (a as x,):`, is the
// item `a as x` (CPython 3.12 ast: one withitem, context_expr a, optional_vars x; any deeper nesting is a
// SyntaxError). tree-sitter wraps its as_pattern in a parenthesized_expression or a one-element tuple, a
// comment beside it included; its events are those of `with a as x:`.
describe('L5c: a parenthesized with item', () => {
  check([
    {
      title: 'with (a as x): reads a, enters, binds x',
      source: 'def f(a):\n    with (a as x):\n        pass\n',
      at: 'CONTROL_STRUCTURE/WITH@1:4',
      steps: ['use:a', '!', 'def:x'],
    },
    {
      title: 'with (a as x,): the trailing-comma form is the same item',
      source: 'def f(a):\n    with (a as x,):\n        pass\n',
      at: 'CONTROL_STRUCTURE/WITH@1:4',
      steps: ['use:a', '!', 'def:x'],
    },
    {
      title: 'with (a as o.y): an attribute store reads its object and can raise',
      source: 'def f(a, o):\n    with (a as o.y):\n        pass\n',
      at: 'CONTROL_STRUCTURE/WITH@1:4',
      steps: ['use:a', '!', 'use:o', '!'],
    },
    {
      title: "with (a as (p, q)): the unpacking raise merges into __enter__'s",
      source: 'def f(a):\n    with (a as (p, q)):\n        pass\n',
      at: 'CONTROL_STRUCTURE/WITH@1:4',
      steps: ['use:a', '!', 'def:p', 'def:q'],
    },
    {
      title: 'a comment inside the parentheses changes nothing',
      source: 'def f(a):\n    with (a as x  # c\n          ):\n        pass\n',
      at: 'CONTROL_STRUCTURE/WITH@1:4',
      steps: ['use:a', '!', 'def:x'],
    },
    {
      title: 'a comment before the trailing-comma item changes nothing',
      source: 'def f(a):\n    with (  # c\n        a as x,\n    ):\n        pass\n',
      at: 'CONTROL_STRUCTURE/WITH@1:4',
      steps: ['use:a', '!', 'def:x'],
    },
    {
      title: 'async with (a as x): the same',
      source: 'async def f(a):\n    async with (a as x):\n        pass\n',
      at: 'CONTROL_STRUCTURE/WITH@1:4',
      steps: ['use:a', '!', 'def:x'],
    },
  ]);

  it('locals: each parenthesized form binds its names; an attribute target binds none', async () => {
    const source = [
      'def f(a, o):',
      '    with (a as x):',
      '        pass',
      '    with (a as y,):',
      '        pass',
      '    with (a as (p, q)):',
      '        pass',
      '    with (a as o.z):',
      '        pass',
      '    with (a as w  # c',
      '          ):',
      '        pass',
      '',
    ].join('\n');
    expect(await localsOf(source)).toEqual(['a', 'o', 'p', 'q', 'w', 'x', 'y']);
  });
});

// L5c round two (review B): a backslash continuation inside the parentheses is an extra like a comment.
describe('L5c round two: a line continuation beside the item', () => {
  check([
    {
      title: 'with (a as x \\ ): binds x',
      source: 'def f(a):\n    with (a as x \\\n    ):\n        pass\n',
      at: 'CONTROL_STRUCTURE/WITH@1:4',
      steps: ['use:a', '!', 'def:x'],
    },
    {
      title: 'with ( \\ a as x,): binds x',
      source: 'def f(a):\n    with ( \\\n        a as x,):\n        pass\n',
      at: 'CONTROL_STRUCTURE/WITH@1:4',
      steps: ['use:a', '!', 'def:x'],
    },
  ]);

  it('locals: both continuation forms bind', async () => {
    const source =
      'def f(a):\n    with (a as x \\\n    ):\n        pass\n    with ( \\\n        a as y,):\n        pass\n';
    expect(await localsOf(source)).toEqual(['a', 'x', 'y']);
  });
});
