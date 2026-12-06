// The statement-level CFG builder (CPG layers phase 2 part L2b, BMO-159; ND-14, controller decisions
// 220, 231, 235) over Python's statement hook on real trees (the pinned wasm grammar). Every expected
// edge is derived by hand from build.ts's contract, the L1 design note §2 and readings 3.1-3.6; a node
// is named by its type (or label) and its header's start, counted by hand (0-based rows, columns).
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isWorkspacePath, type WorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import type { SyntaxNode } from '../contract';
import { pythonStatements } from '../python';
import { buildMethodCfg, expandFinally } from './build';
import type { CfgNode, ExpandedCfg, MethodCfg } from './types';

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

/** The `body` block of the first function `f`, in pre-order. */
function bodyOf(root: SyntaxNode): SyntaxNode {
  const stack = [root];
  for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
    if (node.type === 'function_definition' && node.childForFieldName('name')?.text === 'f') {
      const body = node.childForFieldName('body');
      if (body !== null) return body;
    }
    stack.push(...node.namedChildren.toReversed());
  }
  throw new Error('no function f');
}

/** `f`'s CFG, read while the tree is alive; `use` sees it before the tree is released. */
async function withCfg<T>(source: string, use: (cfg: MethodCfg | undefined) => T): Promise<T> {
  const parsed = await service.parse({ key: MAIN, text: source });
  if (!parsed.ok) throw new Error(parsed.error.message);
  try {
    return use(buildMethodCfg(bodyOf(parsed.handle.root), pythonStatements));
  } finally {
    parsed.handle.release();
  }
}

/** METHOD, EXIT (METHOD_RETURN), or the node's type (STATEMENT, CONTROL_STRUCTURE) or label @row:col. */
function name(node: CfgNode | undefined): string {
  if (node === undefined) return '?';
  if (!('header' in node)) return node.label === 'METHOD' ? 'METHOD' : 'EXIT';
  const tag =
    node.label === 'STATEMENT' || node.label === 'CONTROL_STRUCTURE' ? node.type : node.label;
  const at = node.header.node.startPosition;
  return `${tag}@${String(at.row)}:${String(at.column)}`;
}

function edgeLines(cfg: MethodCfg): string[] {
  return cfg.edges.map((e) => `${name(cfg.nodes[e.from])} -${e.kind}-> ${name(cfg.nodes[e.to])}`);
}

/** The edges as `FROM -kind-> TO`, sorted as text (duplicates kept), and the unreachable nodes. */
async function flow(source: string): Promise<{ edges: string[]; unreachable: string[] }> {
  return withCfg(source, (cfg) => {
    if (cfg === undefined) throw new Error('no CFG');
    return {
      edges: edgeLines(cfg).toSorted(),
      unreachable: cfg.unreachable.map((i) => name(cfg.nodes[i])),
    };
  });
}

/** A template's non-empty lines, trimmed, sorted as text. */
function sorted(text: string): string[] {
  return text
    .split('\n')
    .map((row) => row.trim())
    .filter((row) => row !== '')
    .toSorted();
}

describe('buildMethodCfg: sequence, entry and exit', () => {
  it('runs a list in order from METHOD; a return goes to EXIT; a raise at METHOD level has no edge', async () => {
    const source = 'def f():\n    x = 1\n    g()\n    return x\n';
    expect(await flow(source)).toEqual({
      edges: sorted(`
        METHOD -next-> assignment@1:4
        assignment@1:4 -next-> expression@2:4
        expression@2:4 -next-> RETURN@3:4
        RETURN@3:4 -next-> EXIT
      `),
      unreachable: [],
    });
  });

  it('falls off the end into EXIT; a docstring-only body is METHOD straight to EXIT', async () => {
    expect(await flow('def f():\n    pass\n')).toEqual({
      edges: sorted('METHOD -next-> pass@1:4\npass@1:4 -next-> EXIT'),
      unreachable: [],
    });
    expect(await flow('def f():\n    """doc"""\n')).toEqual({
      edges: ['METHOD -next-> EXIT'],
      unreachable: [],
    });
  });

  it('assert and raise go to EXIT by exception; a statement after a return is unreachable', async () => {
    const source = 'def f():\n    assert a\n    if b:\n        raise E\n    return g()\n    h()\n';
    expect(await flow(source)).toEqual({
      edges: sorted(`
        METHOD -next-> assert@1:4
        assert@1:4 -exception-> EXIT
        assert@1:4 -next-> IF@2:4
        IF@2:4 -true-> THROW@3:8
        THROW@3:8 -exception-> EXIT
        IF@2:4 -false-> RETURN@4:4
        RETURN@4:4 -next-> EXIT
        expression@5:4 -next-> EXIT
      `),
      unreachable: ['expression@5:4'],
    });
  });

  // Review round 2 (finding 5): assert goes to the raise targets of its context, not always EXIT.
  it('assert under a try raises to the CATCH; under a with also past the with', async () => {
    const source = String.raw`def f():
    try:
        assert a
    except AssertionError:
        pass
    with m():
        assert b
    c()
`;
    expect(await flow(source)).toEqual({
      edges: sorted(`
        METHOD -next-> TRY@1:4
        TRY@1:4 -next-> assert@2:8
        assert@2:8 -exception-> CATCH@3:4
        assert@2:8 -next-> WITH@5:4
        CATCH@3:4 -true-> pass@4:8
        CATCH@3:4 -false-> EXIT
        pass@4:8 -next-> WITH@5:4
        WITH@5:4 -next-> assert@6:8
        assert@6:8 -exception-> expression@7:4
        assert@6:8 -exception-> EXIT
        assert@6:8 -next-> expression@7:4
        expression@7:4 -next-> EXIT
      `),
      unreachable: [],
    });
  });
});

describe('buildMethodCfg: if', () => {
  it('a branch per elif, each later one from the previous false; else from the last false', async () => {
    const source = String.raw`def f():
    if a:
        x = 1
    elif b:
        x = 2
    else:
        x = 3
    y = x
`;
    expect(await flow(source)).toEqual({
      edges: sorted(`
        METHOD -next-> IF@1:4
        IF@1:4 -true-> assignment@2:8
        IF@1:4 -false-> IF@3:4
        IF@3:4 -true-> assignment@4:8
        IF@3:4 -false-> assignment@6:8
        assignment@2:8 -next-> assignment@7:4
        assignment@4:8 -next-> assignment@7:4
        assignment@6:8 -next-> assignment@7:4
        assignment@7:4 -next-> EXIT
      `),
      unreachable: [],
    });
  });

  it('with no else, the false outcome is the if statement out', async () => {
    expect(await flow('def f():\n    if a:\n        x = 1\n    y = 2\n')).toEqual({
      edges: sorted(`
        METHOD -next-> IF@1:4
        IF@1:4 -true-> assignment@2:8
        IF@1:4 -false-> assignment@3:4
        assignment@2:8 -next-> assignment@3:4
        assignment@3:4 -next-> EXIT
      `),
      unreachable: [],
    });
  });

  it('a literal true condition has no false edge: the elif and else are built, unreachable', async () => {
    const source = String.raw`def f():
    if 1:
        a()
    elif b:
        c()
    else:
        d()
`;
    expect(await flow(source)).toEqual({
      edges: sorted(`
        METHOD -next-> IF@1:4
        IF@1:4 -true-> expression@2:8
        expression@2:8 -next-> EXIT
        IF@3:4 -true-> expression@4:8
        IF@3:4 -false-> expression@6:8
        expression@4:8 -next-> EXIT
        expression@6:8 -next-> EXIT
      `),
      unreachable: ['IF@3:4', 'expression@4:8', 'expression@6:8'],
    });
  });

  // Review round 2 (finding 3): an elif's literal condition is honoured too.
  it('elif 0 has no true edge and elif 1 no false edge; their unentered parts are unreachable', async () => {
    const source = String.raw`def f():
    if a:
        b()
    elif 0:
        c()
    elif 1:
        d()
    else:
        e()
`;
    expect(await flow(source)).toEqual({
      edges: sorted(`
        METHOD -next-> IF@1:4
        IF@1:4 -true-> expression@2:8
        IF@1:4 -false-> IF@3:4
        IF@3:4 -false-> IF@5:4
        IF@5:4 -true-> expression@6:8
        expression@2:8 -next-> EXIT
        expression@4:8 -next-> EXIT
        expression@6:8 -next-> EXIT
        expression@8:8 -next-> EXIT
      `),
      unreachable: ['expression@4:8', 'expression@8:8'],
    });
  });
});

describe('buildMethodCfg: loops', () => {
  it('literal conditions keep only feasible edges; unentered bodies are built and unreachable', async () => {
    const source = String.raw`def f():
    if 0:
        x = 1
    while True:
        g()
    h()
`;
    expect(await flow(source)).toEqual({
      edges: sorted(`
        METHOD -next-> IF@1:4
        IF@1:4 -false-> WHILE@3:4
        assignment@2:8 -next-> WHILE@3:4
        WHILE@3:4 -true-> expression@4:8
        expression@4:8 -next-> WHILE@3:4
        expression@5:4 -next-> EXIT
      `),
      unreachable: ['EXIT', 'assignment@2:8', 'expression@5:4'],
    });
  });

  it('while 0: the body is unreachable and still loops back; false goes on', async () => {
    expect(await flow('def f():\n    while 0:\n        g()\n    h()\n')).toEqual({
      edges: sorted(`
        METHOD -next-> WHILE@1:4
        expression@2:8 -next-> WHILE@1:4
        WHILE@1:4 -false-> expression@3:4
        expression@3:4 -next-> EXIT
      `),
      unreachable: ['expression@2:8'],
    });
  });

  it('while with break, continue and else: break skips the else, continue goes to the WHILE', async () => {
    const source = String.raw`def f():
    while a:
        if b:
            break
        if c:
            continue
        g()
    else:
        h()
    k()
`;
    expect(await flow(source)).toEqual({
      edges: sorted(`
        METHOD -next-> WHILE@1:4
        WHILE@1:4 -true-> IF@2:8
        IF@2:8 -true-> BREAK@3:12
        IF@2:8 -false-> IF@4:8
        IF@4:8 -true-> CONTINUE@5:12
        IF@4:8 -false-> expression@6:8
        CONTINUE@5:12 -next-> WHILE@1:4
        expression@6:8 -next-> WHILE@1:4
        WHILE@1:4 -false-> expression@8:8
        expression@8:8 -next-> expression@9:4
        BREAK@3:12 -next-> expression@9:4
        expression@9:4 -next-> EXIT
      `),
      unreachable: [],
    });
  });

  it('a break leaves the innermost loop; for-else runs when the items run out', async () => {
    const source = String.raw`def f():
    for i in a:
        for j in b:
            break
        g()
    else:
        h()
`;
    expect(await flow(source)).toEqual({
      edges: sorted(`
        METHOD -next-> FOR@1:4
        FOR@1:4 -true-> FOR@2:8
        FOR@2:8 -true-> BREAK@3:12
        BREAK@3:12 -next-> expression@4:8
        FOR@2:8 -false-> expression@4:8
        expression@4:8 -next-> FOR@1:4
        FOR@1:4 -false-> expression@6:8
        expression@6:8 -next-> EXIT
      `),
      unreachable: [],
    });
  });
});

describe('buildMethodCfg: with', () => {
  it('a raise in the body also leaves the with (parallel next and exception to one node)', async () => {
    const source = 'def f():\n    with m() as v:\n        x = 1\n        g()\n    h()\n';
    expect(await flow(source)).toEqual({
      edges: sorted(`
        METHOD -next-> WITH@1:4
        WITH@1:4 -next-> assignment@2:8
        assignment@2:8 -next-> expression@3:8
        expression@3:8 -next-> expression@4:4
        expression@3:8 -exception-> expression@4:4
        expression@4:4 -next-> EXIT
      `),
      unreachable: [],
    });
  });

  it('a raise under a suppressing with reaches the next line and EXIT', async () => {
    const source = 'def f():\n    with suppress(E):\n        raise E\n    g()\n';
    expect(await flow(source)).toEqual({
      edges: sorted(`
        METHOD -next-> WITH@1:4
        WITH@1:4 -next-> THROW@2:8
        THROW@2:8 -exception-> expression@3:4
        THROW@2:8 -exception-> EXIT
        expression@3:4 -next-> EXIT
      `),
      unreachable: [],
    });
  });

  it('inside a try, the with header and body raise to the CATCH, the body also past the with', async () => {
    const source = String.raw`def f():
    try:
        with m():
            g()
    except E:
        pass
`;
    expect(await flow(source)).toEqual({
      edges: sorted(`
        METHOD -next-> TRY@1:4
        TRY@1:4 -next-> WITH@2:8
        WITH@2:8 -exception-> CATCH@4:4
        WITH@2:8 -next-> expression@3:12
        expression@3:12 -exception-> CATCH@4:4
        expression@3:12 -next-> EXIT
        expression@3:12 -exception-> EXIT
        CATCH@4:4 -true-> pass@5:8
        CATCH@4:4 -false-> EXIT
        pass@5:8 -next-> EXIT
      `),
      unreachable: [],
    });
  });

  // Review round 2 (finding 8): only raises are collected by a with; break, continue and return are not.
  it('break, continue and return leave a with directly; its raises fall through to the loop', async () => {
    const source = String.raw`def f():
    for i in a:
        with m():
            if b:
                break
            if c:
                continue
            return 1
    g()
`;
    expect(await flow(source)).toEqual({
      edges: sorted(`
        METHOD -next-> FOR@1:4
        FOR@1:4 -true-> WITH@2:8
        FOR@1:4 -false-> expression@8:4
        WITH@2:8 -next-> IF@3:12
        IF@3:12 -exception-> FOR@1:4
        IF@3:12 -true-> BREAK@4:16
        IF@3:12 -false-> IF@5:12
        BREAK@4:16 -next-> expression@8:4
        IF@5:12 -exception-> FOR@1:4
        IF@5:12 -true-> CONTINUE@6:16
        IF@5:12 -false-> RETURN@7:12
        CONTINUE@6:16 -next-> FOR@1:4
        RETURN@7:12 -next-> EXIT
        expression@8:4 -next-> EXIT
      `),
      unreachable: [],
    });
  });
});

describe('buildMethodCfg: try and except', () => {
  it('raises go to the first CATCH; false chains; a bare except has no false; else from the body', async () => {
    const source = String.raw`def f():
    try:
        g()
        x = 1
    except E:
        h()
    except:
        k()
    else:
        m()
    n()
`;
    expect(await flow(source)).toEqual({
      edges: sorted(`
        METHOD -next-> TRY@1:4
        TRY@1:4 -next-> expression@2:8
        expression@2:8 -next-> assignment@3:8
        expression@2:8 -exception-> CATCH@4:4
        assignment@3:8 -next-> expression@9:8
        CATCH@4:4 -true-> expression@5:8
        CATCH@4:4 -false-> CATCH@6:4
        CATCH@6:4 -true-> expression@7:8
        expression@5:8 -next-> expression@10:4
        expression@7:8 -next-> expression@10:4
        expression@9:8 -next-> expression@10:4
        expression@10:4 -next-> EXIT
      `),
      unreachable: [],
    });
  });

  it('an inner CATCH raises and fails to match into the outer CATCH; the outer last no-match to EXIT', async () => {
    const source = String.raw`def f():
    try:
        try:
            g()
        except E:
            pass
        h()
    except F:
        pass
`;
    expect(await flow(source)).toEqual({
      edges: sorted(`
        METHOD -next-> TRY@1:4
        TRY@1:4 -next-> TRY@2:8
        TRY@2:8 -next-> expression@3:12
        expression@3:12 -exception-> CATCH@4:8
        expression@3:12 -next-> expression@6:8
        CATCH@4:8 -exception-> CATCH@7:4
        CATCH@4:8 -true-> pass@5:12
        CATCH@4:8 -false-> CATCH@7:4
        pass@5:12 -next-> expression@6:8
        expression@6:8 -exception-> CATCH@7:4
        expression@6:8 -next-> EXIT
        CATCH@7:4 -true-> pass@8:8
        CATCH@7:4 -false-> EXIT
        pass@8:8 -next-> EXIT
      `),
      unreachable: [],
    });
  });

  it('a return in a try body raises to the CATCH and returns to EXIT', async () => {
    const source = String.raw`def f():
    try:
        return g()
    except E:
        return 0
`;
    expect(await flow(source)).toEqual({
      edges: sorted(`
        METHOD -next-> TRY@1:4
        TRY@1:4 -next-> RETURN@2:8
        RETURN@2:8 -exception-> CATCH@3:4
        RETURN@2:8 -next-> EXIT
        CATCH@3:4 -true-> RETURN@4:8
        CATCH@3:4 -false-> EXIT
        RETURN@4:8 -next-> EXIT
      `),
      unreachable: [],
    });
  });

  it('except*: a handler body also goes to the next CATCH, the last one also to EXIT (reading 3.2)', async () => {
    const source = String.raw`def f():
    try:
        g()
    except* A:
        h()
    except* B:
        k()
    m()
`;
    expect(await flow(source)).toEqual({
      edges: sorted(`
        METHOD -next-> TRY@1:4
        TRY@1:4 -next-> expression@2:8
        expression@2:8 -exception-> CATCH@3:4
        expression@2:8 -next-> expression@7:4
        CATCH@3:4 -true-> expression@4:8
        CATCH@3:4 -false-> CATCH@5:4
        expression@4:8 -next-> CATCH@5:4
        expression@4:8 -next-> expression@7:4
        CATCH@5:4 -true-> expression@6:8
        CATCH@5:4 -false-> EXIT
        expression@6:8 -next-> EXIT
        expression@6:8 -next-> expression@7:4
        expression@7:4 -next-> EXIT
      `),
      unreachable: [],
    });
  });

  // Review round 2 (finding 4): every pair of a handler body's out, of every kind, and the enclosing
  // raise targets rather than EXIT.
  it('except* inside a try: a handler body ending in an if passes both outs on; the last to the outer CATCH', async () => {
    const source = String.raw`def f():
    try:
        try:
            g()
        except* A:
            if a:
                h()
        except* B:
            k()
    except E:
        pass
`;
    expect(await flow(source)).toEqual({
      edges: sorted(`
        METHOD -next-> TRY@1:4
        TRY@1:4 -next-> TRY@2:8
        TRY@2:8 -next-> expression@3:12
        expression@3:12 -exception-> CATCH@4:8
        expression@3:12 -next-> EXIT
        CATCH@4:8 -exception-> CATCH@9:4
        CATCH@4:8 -true-> IF@5:12
        CATCH@4:8 -false-> CATCH@7:8
        IF@5:12 -exception-> CATCH@9:4
        IF@5:12 -true-> expression@6:16
        IF@5:12 -false-> CATCH@7:8
        IF@5:12 -false-> EXIT
        expression@6:16 -exception-> CATCH@9:4
        expression@6:16 -next-> CATCH@7:8
        expression@6:16 -next-> EXIT
        CATCH@7:8 -exception-> CATCH@9:4
        CATCH@7:8 -true-> expression@8:12
        CATCH@7:8 -false-> CATCH@9:4
        expression@8:12 -exception-> CATCH@9:4
        expression@8:12 -next-> CATCH@9:4
        expression@8:12 -next-> EXIT
        CATCH@9:4 -true-> pass@10:8
        CATCH@9:4 -false-> EXIT
        pass@10:8 -next-> EXIT
      `),
      unreachable: [],
    });
  });
});

describe('buildMethodCfg: finally', () => {
  it('try/except/finally: every way in reaches the FINALLY; it leaves normally and re-raises', async () => {
    const source = String.raw`def f():
    try:
        g()
    except E:
        h()
    finally:
        k()
    m()
`;
    expect(await flow(source)).toEqual({
      edges: sorted(`
        METHOD -next-> TRY@1:4
        TRY@1:4 -next-> expression@2:8
        expression@2:8 -exception-> CATCH@3:4
        expression@2:8 -next-> FINALLY@5:4
        CATCH@3:4 -exception-> FINALLY@5:4
        CATCH@3:4 -true-> expression@4:8
        CATCH@3:4 -false-> FINALLY@5:4
        expression@4:8 -exception-> FINALLY@5:4
        expression@4:8 -next-> FINALLY@5:4
        FINALLY@5:4 -next-> expression@6:8
        expression@6:8 -next-> expression@7:4
        expression@6:8 -next-> EXIT
        expression@7:4 -next-> EXIT
      `),
      unreachable: [],
    });
  });

  it('try/finally with no handler: a raise in the body enters the FINALLY by exception', async () => {
    const source = 'def f():\n    try:\n        g()\n    finally:\n        h()\n';
    expect(await flow(source)).toEqual({
      edges: sorted(`
        METHOD -next-> TRY@1:4
        TRY@1:4 -next-> expression@2:8
        expression@2:8 -exception-> FINALLY@3:4
        expression@2:8 -next-> FINALLY@3:4
        FINALLY@3:4 -next-> expression@4:8
        expression@4:8 -next-> EXIT
      `),
      unreachable: [],
    });
  });

  it('break, continue, return and raise each enter the finally; it leaves by each way in, kinds kept (reading 3.1)', async () => {
    const source = String.raw`def f():
    for i in a:
        try:
            if b:
                break
            if c:
                continue
            if d:
                return 1
            raise E
        finally:
            if e:
                g()
    h()
`;
    expect(await flow(source)).toEqual({
      edges: sorted(`
        METHOD -next-> FOR@1:4
        FOR@1:4 -true-> TRY@2:8
        FOR@1:4 -false-> expression@13:4
        TRY@2:8 -next-> IF@3:12
        IF@3:12 -true-> BREAK@4:16
        IF@3:12 -false-> IF@5:12
        IF@3:12 -exception-> FINALLY@10:8
        BREAK@4:16 -next-> FINALLY@10:8
        IF@5:12 -true-> CONTINUE@6:16
        IF@5:12 -false-> IF@7:12
        IF@5:12 -exception-> FINALLY@10:8
        CONTINUE@6:16 -next-> FINALLY@10:8
        IF@7:12 -true-> RETURN@8:16
        IF@7:12 -false-> THROW@9:12
        IF@7:12 -exception-> FINALLY@10:8
        RETURN@8:16 -next-> FINALLY@10:8
        THROW@9:12 -exception-> FINALLY@10:8
        FINALLY@10:8 -next-> IF@11:12
        IF@11:12 -true-> expression@12:16
        IF@11:12 -false-> EXIT
        IF@11:12 -false-> expression@13:4
        IF@11:12 -false-> FOR@1:4
        expression@12:16 -next-> EXIT
        expression@12:16 -next-> expression@13:4
        expression@12:16 -next-> FOR@1:4
        expression@13:4 -next-> EXIT
      `),
      unreachable: [],
    });
  });

  it('a finally re-raises into an enclosing CATCH, keeping its kind', async () => {
    const source = String.raw`def f():
    try:
        try:
            g()
        finally:
            h()
    except E:
        pass
`;
    expect(await flow(source)).toEqual({
      edges: sorted(`
        METHOD -next-> TRY@1:4
        TRY@1:4 -next-> TRY@2:8
        TRY@2:8 -next-> expression@3:12
        expression@3:12 -exception-> FINALLY@4:8
        expression@3:12 -next-> FINALLY@4:8
        FINALLY@4:8 -next-> expression@5:12
        expression@5:12 -exception-> CATCH@6:4
        expression@5:12 -next-> CATCH@6:4
        expression@5:12 -next-> EXIT
        CATCH@6:4 -true-> pass@7:8
        CATCH@6:4 -false-> EXIT
        pass@7:8 -next-> EXIT
      `),
      unreachable: [],
    });
  });

  // Review round 2 (finding 1): the return way leaves by `ret`, never by the raise targets.
  it('a return through a finally leaves it for EXIT, not for the enclosing CATCH', async () => {
    const source = String.raw`def f():
    try:
        try:
            return 1
        finally:
            g()
    except E:
        pass
`;
    expect(await flow(source)).toEqual({
      edges: sorted(`
        METHOD -next-> TRY@1:4
        TRY@1:4 -next-> TRY@2:8
        TRY@2:8 -next-> RETURN@3:12
        RETURN@3:12 -next-> FINALLY@4:8
        FINALLY@4:8 -next-> expression@5:12
        expression@5:12 -exception-> CATCH@6:4
        expression@5:12 -next-> EXIT
        CATCH@6:4 -true-> pass@7:8
        CATCH@6:4 -false-> EXIT
        pass@7:8 -next-> EXIT
      `),
      unreachable: [],
    });
  });

  // Review round 2 (finding 6): a try's else runs in the finally context, outside the handlers.
  it('try/except/else/finally: the else raises into the FINALLY, not the CATCH, and leaves through it', async () => {
    const source = String.raw`def f():
    try:
        g()
    except E:
        pass
    else:
        h()
    finally:
        k()
`;
    expect(await flow(source)).toEqual({
      edges: sorted(`
        METHOD -next-> TRY@1:4
        TRY@1:4 -next-> expression@2:8
        expression@2:8 -exception-> CATCH@3:4
        expression@2:8 -next-> expression@6:8
        CATCH@3:4 -exception-> FINALLY@7:4
        CATCH@3:4 -true-> pass@4:8
        CATCH@3:4 -false-> FINALLY@7:4
        pass@4:8 -next-> FINALLY@7:4
        expression@6:8 -exception-> FINALLY@7:4
        expression@6:8 -next-> FINALLY@7:4
        FINALLY@7:4 -next-> expression@8:8
        expression@8:8 -next-> EXIT
      `),
      unreachable: [],
    });
  });
});

describe('buildMethodCfg: match', () => {
  it('each case from the previous false; an irrefutable case ends the chain', async () => {
    const source = String.raw`def f():
    match s:
        case 1:
            a()
        case x if x:
            b()
        case _:
            c()
    e()
`;
    expect(await flow(source)).toEqual({
      edges: sorted(`
        METHOD -next-> MATCH@1:4
        MATCH@1:4 -next-> CASE@2:8
        CASE@2:8 -true-> expression@3:12
        CASE@2:8 -false-> CASE@4:8
        CASE@4:8 -true-> expression@5:12
        CASE@4:8 -false-> CASE@6:8
        CASE@6:8 -true-> expression@7:12
        expression@3:12 -next-> expression@8:4
        expression@5:12 -next-> expression@8:4
        expression@7:12 -next-> expression@8:4
        expression@8:4 -next-> EXIT
      `),
      unreachable: [],
    });
  });

  it('a refutable last case falls out of the match; MATCH and CASE raise to a CATCH', async () => {
    const source = String.raw`def f():
    try:
        match s:
            case 1:
                pass
    except:
        pass
`;
    expect(await flow(source)).toEqual({
      edges: sorted(`
        METHOD -next-> TRY@1:4
        TRY@1:4 -next-> MATCH@2:8
        MATCH@2:8 -exception-> CATCH@5:4
        MATCH@2:8 -next-> CASE@3:12
        CASE@3:12 -exception-> CATCH@5:4
        CASE@3:12 -true-> pass@4:16
        CASE@3:12 -false-> EXIT
        pass@4:16 -next-> EXIT
        CATCH@5:4 -true-> pass@6:8
        pass@6:8 -next-> EXIT
      `),
      unreachable: [],
    });
  });

  // Review round 2 (finding 7): nothing links a case that follows an irrefutable one.
  it('a case after an irrefutable case is unreachable; its false still falls out of the match', async () => {
    const source = String.raw`def f():
    match s:
        case x:
            a()
        case 1:
            b()
`;
    expect(await flow(source)).toEqual({
      edges: sorted(`
        METHOD -next-> MATCH@1:4
        MATCH@1:4 -next-> CASE@2:8
        CASE@2:8 -true-> expression@3:12
        expression@3:12 -next-> EXIT
        CASE@4:8 -true-> expression@5:12
        CASE@4:8 -false-> EXIT
        expression@5:12 -next-> EXIT
      `),
      unreachable: ['CASE@4:8', 'expression@5:12'],
    });
  });
});

describe('buildMethodCfg: the MethodCfg shape', () => {
  it('nodes are METHOD, METHOD_RETURN, then source order; edges sorted by from, to, kind order', async () => {
    const source = String.raw`def f():
    try:
        g()
    except E:
        h()
    finally:
        k()
    m()
`;
    const shape = await withCfg(source, (cfg) => {
      if (cfg === undefined) throw new Error('no CFG');
      return {
        nodes: cfg.nodes.map((node) => [
          node.label,
          name(node),
          'header' in node ? node.header.node.type : null,
        ]),
        edges: cfg.edges.map((e) => [e.from, e.to, e.kind]),
      };
    });
    expect(shape.nodes).toEqual([
      ['METHOD', 'METHOD', null],
      ['METHOD_RETURN', 'EXIT', null],
      ['CONTROL_STRUCTURE', 'TRY@1:4', 'try_statement'],
      ['STATEMENT', 'expression@2:8', 'expression_statement'],
      ['CONTROL_STRUCTURE', 'CATCH@3:4', 'except_clause'],
      ['STATEMENT', 'expression@4:8', 'expression_statement'],
      ['CONTROL_STRUCTURE', 'FINALLY@5:4', 'finally_clause'],
      ['STATEMENT', 'expression@6:8', 'expression_statement'],
      ['STATEMENT', 'expression@7:4', 'expression_statement'],
    ]);
    expect(shape.edges).toEqual([
      [0, 2, 'next'],
      [2, 3, 'next'],
      [3, 4, 'exception'],
      [3, 6, 'next'],
      [4, 5, 'true'],
      [4, 6, 'false'],
      [4, 6, 'exception'],
      [5, 6, 'next'],
      [5, 6, 'exception'],
      [6, 7, 'next'],
      [7, 1, 'next'],
      [7, 8, 'next'],
      [8, 1, 'next'],
    ]);
  });

  // Review round 2 (finding 2): the header's raises and calls are the hook's, not rebuilt.
  it('each node carries its header from the hook: labels, IMPORT and RETURN included', async () => {
    const source = 'def f():\n    import os\n    pass\n    return g(os.sep, h())\n';
    const nodes = await withCfg(source, (cfg) =>
      (cfg?.nodes ?? []).map((node) => [
        node.label,
        'header' in node ? node.header.node.text : null,
        'header' in node ? node.header.raises : null,
        'header' in node ? node.header.calls.map((call) => call.text) : null,
      ]),
    );
    expect(nodes).toEqual([
      ['METHOD', null, null, null],
      ['METHOD_RETURN', null, null, null],
      ['IMPORT', 'import os', true, []],
      ['STATEMENT', 'pass', false, []],
      ['RETURN', 'return g(os.sep, h())', true, ['g(os.sep, h())', 'h()']],
    ]);
  });

  it('a damaged body or an unreadable statement at any depth gives no CFG', async () => {
    // Round 2 (self-found at RED): the first damaged source parsed with no `f`; this one keeps `f`
    // and holds an ERROR in its body.
    const damaged = await withCfg('def f():\n    x = [1,\n    y = 2\n', (cfg) => cfg);
    const unreadable = await withCfg('def f():\n    if a:\n        type(x).y = z\n', (cfg) => cfg);
    expect([damaged, unreadable]).toEqual([undefined, undefined]);
  });
});

// Sabotage gaps (post-implementation, after 76a3572): survivors #4 (a raise recorded as the return
// way) and #20 (a finally's out passed on with no normal way in).
describe('buildMethodCfg: sabotage gaps (post-implementation)', () => {
  it('a raise through a finally leaves it for the enclosing CATCH, and nothing passes the try', async () => {
    const source = String.raw`def f():
    try:
        try:
            raise E
        finally:
            g()
    except E:
        pass
`;
    expect(await flow(source)).toEqual({
      edges: sorted(`
        METHOD -next-> TRY@1:4
        TRY@1:4 -next-> TRY@2:8
        TRY@2:8 -next-> THROW@3:12
        THROW@3:12 -exception-> FINALLY@4:8
        FINALLY@4:8 -next-> expression@5:12
        expression@5:12 -exception-> CATCH@6:4
        expression@5:12 -next-> CATCH@6:4
        CATCH@6:4 -true-> pass@7:8
        CATCH@6:4 -false-> EXIT
        pass@7:8 -next-> EXIT
      `),
      unreachable: [],
    });
  });
});

/** `f`'s CFG and its finally expansion (sprint L3), read while the tree is alive. */
async function withExpanded<T>(
  source: string,
  use: (cfg: MethodCfg, expanded: ExpandedCfg | undefined) => T,
): Promise<T> {
  const parsed = await service.parse({ key: MAIN, text: source });
  if (!parsed.ok) throw new Error(parsed.error.message);
  try {
    const body = bodyOf(parsed.handle.root);
    const cfg = buildMethodCfg(body, pythonStatements);
    if (cfg === undefined) throw new Error('no CFG');
    return use(cfg, expandFinally(body, pythonStatements, cfg));
  } finally {
    parsed.handle.release();
  }
}

/** The expanded edges projected onto the stored nodes (origin of each end, kind kept), as text. */
function projected(cfg: MethodCfg, expanded: ExpandedCfg): string[] {
  const at = (copy: number): CfgNode | undefined => cfg.nodes[expanded.origin[copy] ?? -1];
  return [
    ...new Set(expanded.edges.map((e) => `${name(at(e.from))} -${e.kind}-> ${name(at(e.to))}`)),
  ].toSorted();
}

/** The expanded CFG's `onward` edges, by stored names, sorted; `undefined` when it has none. */
function onward(source: string): Promise<string[] | undefined> {
  return withExpanded(source, (cfg, expanded) => {
    if (expanded === undefined) throw new Error('no expansion');
    const at = (copy: number): string => name(cfg.nodes[expanded.origin[copy] ?? -1]);
    return expanded.onward?.map((e) => `${at(e.from)} -${e.kind}-> ${at(e.to)}`).toSorted();
  });
}

/** How many copies of each stored node, by name, where more than one. */
function copyCounts(cfg: MethodCfg, expanded: ExpandedCfg): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const at of expanded.origin) {
    const key = name(cfg.nodes[at]);
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return Object.fromEntries(Object.entries(counts).filter(([, n]) => n > 1));
}

/**
 * Each copy of the FINALLY named `finallyName`: `in <its in-edges> | out <the out-edges of the copy of
 * `lastName` (the finally body's last statement) that this copy reaches through next edges>`, sorted.
 */
function finallyCopies(
  cfg: MethodCfg,
  expanded: ExpandedCfg,
  finallyName: string,
  lastName: string,
): string[] {
  const at = (copy: number): string => name(cfg.nodes[expanded.origin[copy] ?? -1]);
  const lines: string[] = [];
  for (const [copy] of expanded.origin.entries()) {
    if (at(copy) !== finallyName) continue;
    const into = expanded.edges
      .filter((e) => e.to === copy)
      .map((e) => `${at(e.from)} -${e.kind}->`)
      .toSorted();
    let node = copy;
    for (let step = 0; step < 50 && at(node) !== lastName; step += 1) {
      node = expanded.edges.find((e) => e.from === node && e.kind === 'next')?.to ?? node;
    }
    const out = expanded.edges
      .filter((e) => e.from === node)
      .map((e) => `-${e.kind}-> ${at(e.to)}`)
      .toSorted();
    lines.push(`in ${into.join(', ')} | out ${out.join(', ')}`);
  }
  return lines.toSorted();
}

describe('expandFinally (sprint L3; L1 design §2): each finally body copied once per way in', () => {
  it('a METHOD with no finally: every node its own copy, the stored edges', async () => {
    const source = 'def f(a):\n    if a:\n        g()\n    return a\n';
    await withExpanded(source, (cfg, expanded) => {
      expect(expanded).toEqual({ origin: cfg.nodes.map((_, i) => i), edges: cfg.edges });
    });
  });

  it('H3: one FINALLY copy per way in (exception, return, normal), each leaving only by its own way', async () => {
    const source = `def f(path):
    try:
        f = open(path)
        if f.closed:
            return None
        data = f.read()
    except OSError:
        data = ''
    finally:
        log(path)
    return data
`;
    await withExpanded(source, (cfg, expanded) => {
      if (expanded === undefined) throw new Error('no expansion');
      expect(copyCounts(cfg, expanded)).toEqual({ 'FINALLY@8:4': 3, 'expression@9:8': 3 });
      expect(finallyCopies(cfg, expanded, 'FINALLY@8:4', 'expression@9:8')).toEqual(
        [
          'in CATCH@6:4 -exception->, CATCH@6:4 -false-> | out -next-> EXIT',
          'in RETURN@4:12 -next-> | out -next-> EXIT',
          'in assignment@5:8 -next->, assignment@7:8 -next-> | out -next-> RETURN@10:4',
        ].toSorted(),
      );
      expect(projected(cfg, expanded)).toEqual(edgeLines(cfg).toSorted());
    });
  });

  it('in a loop: break, continue, exception and normal each get a copy that leaves to its own target', async () => {
    const source = `def f(xs):
    for x in xs:
        try:
            if x:
                break
            if x > 1:
                continue
            work(x)
        finally:
            cleanup()
        after(x)
    done()
`;
    await withExpanded(source, (cfg, expanded) => {
      if (expanded === undefined) throw new Error('no expansion');
      expect(copyCounts(cfg, expanded)).toEqual({ 'FINALLY@8:8': 4, 'expression@9:12': 4 });
      expect(finallyCopies(cfg, expanded, 'FINALLY@8:8', 'expression@9:12')).toEqual(
        [
          'in BREAK@4:16 -next-> | out -next-> expression@11:4',
          'in CONTINUE@6:16 -next-> | out -next-> FOR@1:4',
          'in IF@3:12 -exception->, IF@5:12 -exception->, expression@7:12 -exception-> | out -next-> EXIT',
          'in expression@7:12 -next-> | out -next-> expression@10:8',
        ].toSorted(),
      );
      expect(projected(cfg, expanded)).toEqual(edgeLines(cfg).toSorted());
    });
  });

  it('a finally only the return way enters: one copy, out to the EXIT only, no normal copy', async () => {
    // Round two (reviewer B). `return 1` cannot raise (a literal) and the TRY header never does, so only
    // the return way enters; h() after the try is dead code with its own edge out.
    const source = `def f():
    try:
        return 1
    finally:
        log()
    h()
`;
    await withExpanded(source, (cfg, expanded) => {
      if (expanded === undefined) throw new Error('no expansion');
      expect(copyCounts(cfg, expanded)).toEqual({});
      expect(finallyCopies(cfg, expanded, 'FINALLY@3:4', 'expression@4:8')).toEqual([
        'in RETURN@2:8 -next-> | out -next-> EXIT',
      ]);
      expect(projected(cfg, expanded)).toEqual(edgeLines(cfg).toSorted());
    });
  });

  // L5b (decision 300): this finally was entered by no way; the literal while's back jump now enters it.
  it('a finally only an asynchronous exception enters: one copy, re-raising to EXIT', async () => {
    const source = `def f():
    try:
        while True:
            pass
    finally:
        cleanup()
`;
    await withExpanded(source, (cfg, expanded) => {
      if (expanded === undefined) throw new Error('no expansion');
      expect(copyCounts(cfg, expanded)).toEqual({});
      expect(expanded.origin).toHaveLength(cfg.nodes.length);
      expect(finallyCopies(cfg, expanded, 'FINALLY@4:4', 'expression@5:8')).toEqual([
        'in WHILE@2:8 -exception-> | out -next-> EXIT',
      ]);
      expect(projected(cfg, expanded)).toEqual(edgeLines(cfg).toSorted());
    });
  });

  // round two (reviews A and B): REACHING_DEF needs the edges only a with's way on makes.
  it('onward: the exception edges only a WITH way on makes, not one an exc edge also makes', async () => {
    expect(
      await onward('def f(p):\n    with s, open(p):\n        return 1\n    return 2\n'),
    ).toEqual(['WITH@1:4 -exception-> RETURN@3:4']);
    // the inner with's exc is the outer with's collector: both reach `return 2`, so it is not listed
    expect(
      await onward(
        'def f(p):\n    with c:\n        with s, open(p):\n            return 1\n    return 2\n',
      ),
    ).toBeUndefined();
    // in a try with handlers, a finally and a loop: the exc edge goes to the CATCH, the way on on
    expect(
      await onward(`def f():
    for i in y:
        try:
            with a as o.y:
                x = 1
            z = 2
        except E:
            pass
        finally:
            g()
`),
    ).toEqual(['WITH@3:12 -exception-> assignment@5:12']);
    expect(await onward('def f():\n    with a as x:\n        return 1\n')).toBeUndefined();
  });

  // round two (reviews A and B): a try no path reaches whose loop's back jump is unreachable too: no
  // way enters the finally, which keeps one copy with no exit, as stored.
  it('a FINALLY no way enters (its try after a return): one copy, no exit', async () => {
    const source = `def f():
    return
    try:
        while True:
            pass
    finally:
        g()
`;
    await withExpanded(source, (cfg, expanded) => {
      if (expanded === undefined) throw new Error('no expansion');
      expect(copyCounts(cfg, expanded)).toEqual({});
      expect(finallyCopies(cfg, expanded, 'FINALLY@5:4', 'expression@6:8')).toEqual(['in  | out ']);
      expect(projected(cfg, expanded)).toEqual(edgeLines(cfg).toSorted());
    });
  });

  it('a try/finally inside a finally body: copies multiply (2 outer ways, 2 inner ways in each)', async () => {
    const source = `def f():
    try:
        a()
    finally:
        try:
            b()
        finally:
            c()
`;
    await withExpanded(source, (cfg, expanded) => {
      if (expanded === undefined) throw new Error('no expansion');
      expect(copyCounts(cfg, expanded)).toEqual({
        'FINALLY@3:4': 2,
        'TRY@4:8': 2,
        'expression@5:12': 2,
        'FINALLY@6:8': 4,
        'expression@7:12': 4,
      });
      expect(projected(cfg, expanded)).toEqual(edgeLines(cfg).toSorted());
    });
  });

  it('a return inside the finally body leaves every copy by its return, and only the normal copy falls through', async () => {
    const source = `def f(a):
    try:
        g(a)
    finally:
        if a:
            return 1
    h()
`;
    await withExpanded(source, (cfg, expanded) => {
      if (expanded === undefined) throw new Error('no expansion');
      expect(copyCounts(cfg, expanded)).toEqual({
        'FINALLY@3:4': 2,
        'IF@4:8': 2,
        'RETURN@5:12': 2,
      });
      expect(finallyCopies(cfg, expanded, 'FINALLY@3:4', 'IF@4:8')).toEqual(
        [
          'in expression@2:8 -exception-> | out -false-> EXIT, -true-> RETURN@5:12',
          'in expression@2:8 -next-> | out -false-> expression@6:4, -true-> RETURN@5:12',
        ].toSorted(),
      );
      expect(projected(cfg, expanded)).toEqual(edgeLines(cfg).toSorted());
    });
  });
});

// L5b (decision 300, BMO-159): the two ways CPython has that the stored CFG lacked. Each expected edge is
// derived by hand from buildMethodCfg's contract and checked against CPython 3.12's dis (its exception
// table): reports/L5b-checkpoint.md sections 1 and 2.
describe('buildMethodCfg: an asynchronous exception at a literal while (L5b gap 1)', () => {
  it('try: while True: pass / finally: the back jump enters the finally, which re-raises', async () => {
    // dis: ExceptionTable 24 to 28 -> 30 (the body -> the finally's exception copy, RERAISE 0); after()
    // has no instruction.
    const source = `def f():
    try:
        while True:
            pass
    finally:
        cleanup()
    after()
`;
    expect(await flow(source)).toEqual({
      edges: sorted(`
        METHOD -next-> TRY@1:4
        TRY@1:4 -next-> WHILE@2:8
        WHILE@2:8 -true-> pass@3:12
        pass@3:12 -next-> WHILE@2:8
        WHILE@2:8 -exception-> FINALLY@4:4
        FINALLY@4:4 -next-> expression@5:8
        expression@5:8 -next-> EXIT
        expression@6:4 -next-> EXIT
      `),
      unreachable: ['expression@6:4'],
    });
  });

  it('with handlers the back jump enters the first CATCH; no match goes on to the finally', async () => {
    // dis: 4 to 20 -> 22 (the body -> except E), then no match -> RERAISE -> the finally (66 to 70 -> 96).
    const source = `def f():
    try:
        while True:
            pass
    except E:
        handle()
    finally:
        cleanup()
`;
    expect(await flow(source)).toEqual({
      edges: sorted(`
        METHOD -next-> TRY@1:4
        TRY@1:4 -next-> WHILE@2:8
        WHILE@2:8 -true-> pass@3:12
        pass@3:12 -next-> WHILE@2:8
        WHILE@2:8 -exception-> CATCH@4:4
        CATCH@4:4 -exception-> FINALLY@6:4
        CATCH@4:4 -true-> expression@5:8
        CATCH@4:4 -false-> FINALLY@6:4
        expression@5:8 -exception-> FINALLY@6:4
        expression@5:8 -next-> FINALLY@6:4
        FINALLY@6:4 -next-> expression@7:8
        expression@7:8 -next-> EXIT
      `),
      unreachable: [],
    });
  });

  it("in a with, the back jump's exception leaves by the with's __exit__ (it may suppress)", async () => {
    // dis: 14 to 20 -> 22 (the body -> a.__exit__), POP_JUMP_IF_TRUE on suppression -> after() at 38.
    const source = `def f():
    with a:
        while True:
            pass
    after()
`;
    expect(await flow(source)).toEqual({
      edges: sorted(`
        METHOD -next-> WITH@1:4
        WITH@1:4 -next-> WHILE@2:8
        WHILE@2:8 -true-> pass@3:12
        pass@3:12 -next-> WHILE@2:8
        WHILE@2:8 -exception-> expression@4:4
        expression@4:4 -next-> EXIT
      `),
      unreachable: [],
    });
  });

  it('a continue is a back jump too: while 1 left only by a dead return', async () => {
    const source = `def f():
    try:
        while 1:
            if True:
                continue
            return 0
    finally:
        h()
`;
    expect(await flow(source)).toEqual({
      edges: sorted(`
        METHOD -next-> TRY@1:4
        TRY@1:4 -next-> WHILE@2:8
        WHILE@2:8 -true-> IF@3:12
        IF@3:12 -true-> CONTINUE@4:16
        CONTINUE@4:16 -next-> WHILE@2:8
        WHILE@2:8 -exception-> FINALLY@6:4
        RETURN@5:12 -next-> FINALLY@6:4
        FINALLY@6:4 -next-> expression@7:8
        expression@7:8 -next-> EXIT
      `),
      unreachable: ['RETURN@5:12'],
    });
  });

  it('a continue through an inner finally is a back jump from the end of that finally', async () => {
    // round two (review A): dis puts JUMP_BACKWARD after the inner finally's pass, inside the outer
    // finally's exception range; nothing else enters the outer finally.
    const source = `def f():
    try:
        while True:
            try:
                continue
            finally:
                pass
    finally:
        cleanup()
`;
    expect(await flow(source)).toEqual({
      edges: sorted(`
        METHOD -next-> TRY@1:4
        TRY@1:4 -next-> WHILE@2:8
        WHILE@2:8 -true-> TRY@3:12
        TRY@3:12 -next-> CONTINUE@4:16
        CONTINUE@4:16 -next-> FINALLY@5:12
        FINALLY@5:12 -next-> pass@6:16
        pass@6:16 -next-> WHILE@2:8
        WHILE@2:8 -exception-> FINALLY@7:4
        FINALLY@7:4 -next-> expression@8:8
        expression@8:8 -next-> EXIT
      `),
      unreachable: [],
    });
  });

  it('a back edge only from unreachable code is no back jump: no edge', async () => {
    // round two (review B): dis of both has no JUMP_BACKWARD (`if False:` compiles to nothing; the
    // statement after a return is dropped).
    expect(
      await flow(`def f():
    try:
        while True:
            if False:
                continue
            return 1
    except E:
        h()
`),
    ).toEqual({
      edges: sorted(`
        METHOD -next-> TRY@1:4
        TRY@1:4 -next-> WHILE@2:8
        WHILE@2:8 -true-> IF@3:12
        IF@3:12 -false-> RETURN@5:12
        CONTINUE@4:16 -next-> WHILE@2:8
        RETURN@5:12 -next-> EXIT
        CATCH@6:4 -true-> expression@7:8
        CATCH@6:4 -false-> EXIT
        expression@7:8 -next-> EXIT
      `),
      unreachable: ['CONTINUE@4:16', 'CATCH@6:4', 'expression@7:8'],
    });
    expect(
      await flow(`def f():
    try:
        while True:
            return 1
            x = 2
    finally:
        use(x)
`),
    ).toEqual({
      edges: sorted(`
        METHOD -next-> TRY@1:4
        TRY@1:4 -next-> WHILE@2:8
        WHILE@2:8 -true-> RETURN@3:12
        RETURN@3:12 -next-> FINALLY@5:4
        assignment@4:12 -next-> WHILE@2:8
        FINALLY@5:4 -next-> expression@6:8
        expression@6:8 -next-> EXIT
      `),
      unreachable: ['assignment@4:12'],
    });
  });

  it('a body left only by break has no back jump: no edge', async () => {
    // round two (review A): dis of `while True: g(); break` has no JUMP_BACKWARD.
    expect(
      await flow(`def f():
    try:
        while True:
            g()
            break
    finally:
        h()
`),
    ).toEqual({
      edges: sorted(`
        METHOD -next-> TRY@1:4
        TRY@1:4 -next-> WHILE@2:8
        WHILE@2:8 -true-> expression@3:12
        expression@3:12 -exception-> FINALLY@5:4
        expression@3:12 -next-> BREAK@4:12
        BREAK@4:12 -next-> FINALLY@5:4
        FINALLY@5:4 -next-> expression@6:8
        expression@6:8 -next-> EXIT
      `),
      unreachable: [],
    });
  });

  it('no back jump, no edge: while True whose body returns; while False; a top-level loop', async () => {
    // dis: `while True: return 1` has no JUMP_BACKWARD; `while False:` compiles to nothing.
    expect(
      await flow(`def f():
    try:
        while True:
            return 1
    finally:
        cleanup()
`),
    ).toEqual({
      edges: sorted(`
        METHOD -next-> TRY@1:4
        TRY@1:4 -next-> WHILE@2:8
        WHILE@2:8 -true-> RETURN@3:12
        RETURN@3:12 -next-> FINALLY@4:4
        FINALLY@4:4 -next-> expression@5:8
        expression@5:8 -next-> EXIT
      `),
      unreachable: [],
    });
    // the unentered body still links back (every list is built), but a literal-false loop never jumps
    expect(
      await flow(`def f():
    try:
        while False:
            pass
    finally:
        h()
`),
    ).toEqual({
      edges: sorted(`
        METHOD -next-> TRY@1:4
        TRY@1:4 -next-> WHILE@2:8
        WHILE@2:8 -false-> FINALLY@4:4
        pass@3:12 -next-> WHILE@2:8
        FINALLY@4:4 -next-> expression@5:8
        expression@5:8 -next-> EXIT
      `),
      unreachable: ['pass@3:12'],
    });
    // at the METHOD's top level `exc` is empty: no target, no edge
    expect(await flow('def f():\n    while True:\n        pass\n')).toEqual({
      edges: sorted(`
        METHOD -next-> WHILE@1:4
        WHILE@1:4 -true-> pass@2:8
        pass@2:8 -next-> WHILE@1:4
      `),
      unreachable: ['EXIT'],
    });
  });
});

describe('buildMethodCfg: a with of several items (L5b gap 2)', () => {
  it('with s, open(p): an earlier __exit__ may suppress a later item: the WITH leads on by exception', async () => {
    // dis: 14 to 36 -> 118 (open(p) and its __enter__ -> s.__exit__), suppressed -> return False.
    const source = `def f(p):
    with s, open(p):
        return True
    return False
`;
    expect(await flow(source)).toEqual({
      edges: sorted(`
        METHOD -next-> WITH@1:4
        WITH@1:4 -next-> RETURN@2:8
        RETURN@2:8 -next-> EXIT
        WITH@1:4 -exception-> RETURN@3:4
        RETURN@3:4 -next-> EXIT
      `),
      unreachable: [],
    });
  });

  it('inside a try the re-raise to the handler stays beside the new way on', async () => {
    const source = `def f():
    try:
        with a, b:
            x = 1
        y = 2
    except E:
        pass
`;
    expect(await flow(source)).toEqual({
      edges: sorted(`
        METHOD -next-> TRY@1:4
        TRY@1:4 -next-> WITH@2:8
        WITH@2:8 -exception-> CATCH@5:4
        WITH@2:8 -next-> assignment@3:12
        WITH@2:8 -exception-> assignment@4:8
        assignment@3:12 -next-> assignment@4:8
        assignment@4:8 -next-> EXIT
        CATCH@5:4 -true-> pass@6:8
        CATCH@5:4 -false-> EXIT
        pass@6:8 -next-> EXIT
      `),
      unreachable: [],
    });
  });

  it('in a loop the way on is the back edge', async () => {
    const source = `def f():
    for x in y:
        with a, b:
            return 1
`;
    expect(await flow(source)).toEqual({
      edges: sorted(`
        METHOD -next-> FOR@1:4
        FOR@1:4 -true-> WITH@2:8
        WITH@2:8 -next-> RETURN@3:12
        RETURN@3:12 -next-> EXIT
        WITH@2:8 -exception-> FOR@1:4
        FOR@1:4 -false-> EXIT
      `),
      unreachable: [],
    });
  });

  // The items as CPython's ast.With.items counts them (checkpoint section 2): two or more get the way on,
  // and so does one item whose `as` store can raise inside its own __exit__'s protection (round two,
  // review B: dis of `with a as x.y` puts STORE_ATTR in `14 to 26 -> 46`, the suppressing handler).
  const several = [
    'a, b, c',
    '(a, b)',
    '(a, b,)',
    '(a as x, b)',
    'a as x, b as y',
    'a as x.y',
    'a as x[0]',
    'a as (x, y)',
    'a as [x]',
    '(a as x.y)',
  ];
  const one = ['(a, b) as c', '(a)', 'a', 'a as x', 'a as (x)', '(a as x)'];
  it.each(several)('with %s: the way on', async (items) => {
    expect(await flow(`def f():\n    with ${items}:\n        return 1\n    return 2\n`)).toEqual({
      edges: sorted(`
        METHOD -next-> WITH@1:4
        WITH@1:4 -next-> RETURN@2:8
        RETURN@2:8 -next-> EXIT
        WITH@1:4 -exception-> RETURN@3:4
        RETURN@3:4 -next-> EXIT
      `),
      unreachable: [],
    });
  });
  it.each(one)('with %s: one item, no way on', async (items) => {
    expect(await flow(`def f():\n    with ${items}:\n        return 1\n    return 2\n`)).toEqual({
      edges: sorted(`
        METHOD -next-> WITH@1:4
        WITH@1:4 -next-> RETURN@2:8
        RETURN@2:8 -next-> EXIT
        RETURN@3:4 -next-> EXIT
      `),
      unreachable: ['RETURN@3:4'],
    });
  });

  it('async with a, b: the same', async () => {
    expect(
      await flow('async def f():\n    async with a, b:\n        return 1\n    return 2\n'),
    ).toEqual({
      edges: sorted(`
        METHOD -next-> WITH@1:4
        WITH@1:4 -next-> RETURN@2:8
        RETURN@2:8 -next-> EXIT
        WITH@1:4 -exception-> RETURN@3:4
        RETURN@3:4 -next-> EXIT
      `),
      unreachable: [],
    });
  });

  it('nested with a: with b: was already right (the inner header raises into the outer collector)', async () => {
    // dis: 14 to 26 -> 110 (b's __enter__ -> a.__exit__), suppressed -> return 2.
    const source = `def f():
    with a:
        with b:
            return 1
    return 2
`;
    expect(await flow(source)).toEqual({
      edges: sorted(`
        METHOD -next-> WITH@1:4
        WITH@1:4 -next-> WITH@2:8
        WITH@2:8 -next-> RETURN@3:12
        RETURN@3:12 -next-> EXIT
        WITH@2:8 -exception-> RETURN@4:4
        RETURN@4:4 -next-> EXIT
      `),
      unreachable: [],
    });
  });
});

// L5d (decisions 306 and 311, BMO-159): an exit is gone exactly when CPython 3.12 loses it at optimize 0
// AND at optimize 1. Each expected edge follows the CASE/IF/WHILE/assert rules of the contract; each
// unreachable node has no instruction in dis at either level (reports/L5d-checkpoint.md §2).
describe('buildMethodCfg: conditions CPython folds (L5d)', () => {
  it('while not False is an endless loop: its back jump enters the first CATCH', async () => {
    // As L5b's while True (same dis); after it nothing but the handler and the finally.
    const source = `def f():
    try:
        while not False:
            pass
    except E:
        handle()
    finally:
        cleanup()
`;
    expect(await flow(source)).toEqual({
      edges: sorted(`
        METHOD -next-> TRY@1:4
        TRY@1:4 -next-> WHILE@2:8
        WHILE@2:8 -true-> pass@3:12
        pass@3:12 -next-> WHILE@2:8
        WHILE@2:8 -exception-> CATCH@4:4
        CATCH@4:4 -exception-> FINALLY@6:4
        CATCH@4:4 -true-> expression@5:8
        CATCH@4:4 -false-> FINALLY@6:4
        expression@5:8 -exception-> FINALLY@6:4
        expression@5:8 -next-> FINALLY@6:4
        FINALLY@6:4 -next-> expression@7:8
        expression@7:8 -next-> EXIT
      `),
      unreachable: [],
    });
  });

  it('v and False raises and only ends false; False and v neither; __debug__ keeps both, safe', async () => {
    // dis -O0: lines 4 and 6 have no instruction; -O1: lines 4, 6 and 8. Line 8 runs at -O0.
    const source = `def f(v):
    try:
        if v and False:
            a()
        if False and v:
            b()
        if __debug__:
            c()
    except E:
        pass
`;
    expect(await flow(source)).toEqual({
      edges: sorted(`
        METHOD -next-> TRY@1:4
        TRY@1:4 -next-> IF@2:8
        IF@2:8 -exception-> CATCH@8:4
        IF@2:8 -false-> IF@4:8
        expression@3:12 -exception-> CATCH@8:4
        expression@3:12 -next-> IF@4:8
        IF@4:8 -false-> IF@6:8
        expression@5:12 -exception-> CATCH@8:4
        expression@5:12 -next-> IF@6:8
        IF@6:8 -true-> expression@7:12
        IF@6:8 -false-> EXIT
        expression@7:12 -exception-> CATCH@8:4
        expression@7:12 -next-> EXIT
        CATCH@8:4 -true-> pass@9:8
        CATCH@8:4 -false-> EXIT
        pass@9:8 -next-> EXIT
      `),
      unreachable: ['expression@3:12', 'expression@5:12'],
    });
  });

  it('assert not False does not raise; assert () raises and still goes on (D1: -O drops it)', async () => {
    // dis -O0: line 3 has no instruction; line 4 is LOAD_ASSERTION_ERROR, RAISE_VARARGS. -O1: neither.
    const source = `def f():
    try:
        assert not False
        assert ()
    except E:
        pass
`;
    expect(await flow(source)).toEqual({
      edges: sorted(`
        METHOD -next-> TRY@1:4
        TRY@1:4 -next-> assert@2:8
        assert@2:8 -next-> assert@3:8
        assert@3:8 -exception-> CATCH@4:4
        assert@3:8 -next-> EXIT
        CATCH@4:4 -true-> pass@5:8
        CATCH@4:4 -false-> EXIT
        pass@5:8 -next-> EXIT
      `),
      unreachable: [],
    });
  });

  it('case guards: false skips the body; true on an irrefutable pattern ends the chain', async () => {
    // dis -O0 and -O1: lines 4, 9 and 10 have no instruction.
    const source = `def f(v):
    match v:
        case _ if 0:
            a()
        case 1 if v or True:
            b()
        case _ if True:
            c()
        case 2:
            d()
`;
    expect(await flow(source)).toEqual({
      edges: sorted(`
        METHOD -next-> MATCH@1:4
        MATCH@1:4 -next-> CASE@2:8
        CASE@2:8 -false-> CASE@4:8
        expression@3:12 -next-> EXIT
        CASE@4:8 -true-> expression@5:12
        CASE@4:8 -false-> CASE@6:8
        expression@5:12 -next-> EXIT
        CASE@6:8 -true-> expression@7:12
        expression@7:12 -next-> EXIT
        CASE@8:8 -true-> expression@9:12
        CASE@8:8 -false-> EXIT
        expression@9:12 -next-> EXIT
      `),
      unreachable: ['expression@3:12', 'CASE@8:8', 'expression@9:12'],
    });
  });

  it('while 1 - 1: the body is dead, the else runs', async () => {
    // dis -O0 and -O1: line 3 has no instruction.
    const source = `def f():
    while 1 - 1:
        a()
    else:
        b()
    c()
`;
    expect(await flow(source)).toEqual({
      edges: sorted(`
        METHOD -next-> WHILE@1:4
        WHILE@1:4 -false-> expression@4:8
        expression@2:8 -next-> WHILE@1:4
        expression@4:8 -next-> expression@5:4
        expression@5:4 -next-> EXIT
      `),
      unreachable: ['expression@2:8'],
    });
  });
});
