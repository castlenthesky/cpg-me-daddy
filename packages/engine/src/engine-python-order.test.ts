// Which binding of a name Python reads where the name has several, or only later ones (loop 15 decision 764),
// through the whole engine: python-path alone, and with the real `ty server` beside it (CPG_TY; in CI it must
// be there). Both must say the same.
//
// After `#=`, all that a line links to: `<edge type> <target>...`, the target's file without `.py`, a `?`
// before one that is `ambiguous`, and nothing for no link. Read off two runs of each program under CPython
// 3.14, one with `C` in the environment and a `fastlib` installed, one with neither: where the two differ, the
// source does not decide. Each was run under 3.12 too; `dated.py`, `ann.py` and `hints.py` read otherwise there.
// Two rules of cpg's stand between Python and a mark, each noted where it applies: a call through a variable
// links to the variable, and what python calls a builtin has a CALLS edge alone.
// A `~` stands before an edge that only ty gives: python-path leaves open a use in a class body that can reach
// that body's own member alone (RefSite.reaches).
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { readNodeLocation, type GraphEdge, type GraphNode } from '@cpg/model';
import type { SubprocessHandle } from '@cpg/resolve';
import { createMemoryStore } from '@cpg/sink';
import { beforeAll, describe, expect, it } from 'vitest';
import { createTy, nodeProcessHost } from './checker';
import { createEngine } from './engine';

const TY = process.env['CPG_TY'] ?? '';
const LINKS = new Set(['CALLS', 'IMPORTS', 'REFERENCES', 'USES_TYPE', 'INHERITS_FROM']);

const WORKSPACE: Readonly<Record<string, readonly string[]>> = {
  'flags.py': ['import os', "c = 'C' in os.environ"],
  'm.py': [
    'def g(): return []',
    'def other(): return 1',
    'def wrap(f): return f',
    'def deco(f): return f',
    'class T: pass',
  ],
  'n.py': ['def g(): return []'],
  'quiet.py': ['def h(): return 1'],
  'pkg/__init__.py': [],
  'pkg/x.py': ['def f(): return 1'],
  'pkg/y.py': ['def f(): return 1'],
  // A base is read where the class stands, before the class has its name; in a class body, that body's first.
  'base.py': [
    'from m import T',
    'class A(T): pass  #= INHERITS_FROM m/T#',
    'class T(T): pass  #= INHERITS_FROM m/T#',
    'class B(T): pass  #= INHERITS_FROM base/T#',
    'class K:',
    '    class T: pass',
    '    class In(T): pass  #= INHERITS_FROM base/K#T#',
    'class Out(T): pass  #= INHERITS_FROM base/T#',
  ],
  'either.py': [
    'from flags import c',
    'from m import wrap',
    'if c:',
    '    from m import g, T',
    'else:',
    '    def g(): return 2',
    '    class T: pass',
    'g()  #= CALLS ?either/g(). ?m/g().',
    'def late(): return g()  #= CALLS ?either/g(). ?m/g().',
    // INHERITS_FROM has no status to say it with, so an ambiguous base has no edge (decision 126).
    'class Sub(T): pass  #=',
    'k = wrap(g)  #= CALLS m/wrap().; REFERENCES ?either/g(). ?m/g().',
  ],
  // Inside an arm that arm alone counts, and after both the def above them is gone.
  'arms.py': [
    'from flags import c',
    'def g(): return 1',
    'if c:',
    '    from m import g',
    '    g()  #= CALLS m/g().',
    'else:',
    '    g()  #= CALLS arms/g().',
    '    from n import g',
    'g()  #= CALLS ?m/g(). ?n/g().',
  ],
  // Read at once: a class body, a comprehension, a default. A lambda's body is read when it is called.
  'when.py': [
    'from m import g',
    'class K:',
    '    a = g()  #= CALLS m/g().',
    "xs = [g() for _ in 'ab']  #= CALLS m/g().",
    'k = lambda: g()  #= CALLS when/g().',
    'def f(x=g()): pass  #= CALLS m/g().',
    'def g(): return 1',
  ],
  // A generator runs when it is consumed, which its place does not say; its first iterable is read at once.
  'lazy.py': [
    'from m import g',
    "it = (g() for _ in 'ab')  #= CALLS ?lazy/g(). ?m/g().",
    'at = (i for i in g())  #= CALLS m/g().',
    'def g(): return 1',
  ],
  'above.py': [
    "n = len('ab')  #= CALLS builtin len().",
    'def len(x): return 0',
    "k = len('ab')  #= CALLS above/len().",
    'del len',
    "len('ab')  #= CALLS builtin len().",
    "def late(): return len('ab')  #= CALLS builtin len().",
    'class K:',
    "    a = sorted('ab')  #= CALLS builtin sorted().",
    '    def sorted(self): return 1',
    '    b = sorted(None)  #= ~CALLS above/K#sorted().',
  ],
  // 4.2.2: a class body's names are for the statements of that body alone: not for a comprehension's inside,
  // though its first iterable is read outside it, nor for a lambda or a def.
  'body.py': [
    'def g(): return []',
    'class K:',
    '    a = g()  #= CALLS body/g().',
    '    from m import g',
    '    b = g()  #= CALLS m/g().',
    "    c = [g() for _ in 'ab']  #= CALLS body/g().",
    "    h = [i for _ in 'ab' for i in g()]  #= CALLS body/g().",
    '    d = [i for i in g()]  #= CALLS m/g().',
    '    e = lambda: g()  #= CALLS body/g().',
    '    def f(self): return g()  #= CALLS body/g().',
  ],
  // A class body reads its own names and then the module's: the function between them has no say.
  'outer.py': [
    'def g(): return 0',
    'def outer():',
    '    def g(): return 1',
    '    class K:',
    '        a = g()  #= CALLS outer/g().',
    '        g = 1',
  ],
  'late.py': [
    'from m import other',
    // The variable g, which holds m's `other` when anybody can call `early`.
    'def early(): return g()  #= CALLS late/g.',
    'def g(): return 1',
    'g()  #= CALLS late/g().',
    'g = other  #= REFERENCES m/other().',
    'g()  #= CALLS late/g.',
    'def end(): return g()  #= CALLS late/g.',
  ],
  'maybe.py': [
    'from flags import c',
    'def h(): return 1',
    'class K:',
    '    if c:',
    '        def h(): return 2',
    '    a = h()  #= CALLS ?maybe/K#h(). ?maybe/h().',
    'class L:',
    '    if c:',
    '        def len(x): return 2',
    // The builtin is no candidate of the graph: the doubt says that there is another.
    "    a = len('ab')  #= CALLS ?maybe/L#len().",
  ],
  'rebind.py': [
    'from m import deco, g, wrap',
    'def x(): return 1',
    'x = wrap(x)  #= CALLS m/wrap().; REFERENCES rebind/x().',
    'g = wrap(g)  #= CALLS m/wrap().; REFERENCES m/g().',
    '@deco  #= CALLS m/deco().',
    'def deco(f): return f',
    '@deco  #= CALLS rebind/deco().',
    'def y(): return 1',
    'class C: pass',
    'C = C()  #= CALLS rebind/C#',
  ],
  'field.py': [
    'from m import wrap',
    'import m as v',
    'class K:',
    '    a = wrap(dict)  #= CALLS m/wrap().',
    '    b = v.g()  #= CALLS m/g().',
    '    c = wrap(v)  #= CALLS m/wrap().',
    '    def dict(self): return 1',
    '    def v(self): return 1',
    '    d = wrap(dict)  #= CALLS m/wrap().; ~REFERENCES field/K#dict().',
  ],
  // Both statements bind `pkg`, to one module object, and each adds its submodule to it.
  'sub.py': [
    'import pkg.x',
    'import pkg.y',
    'pkg.x.f()  #= CALLS pkg/x/f().',
    'pkg.y.f()  #= CALLS pkg/y/f().',
  ],
  'parts.py': [
    'from flags import c',
    'if c:',
    '    import m as v',
    'else:',
    '    import n as v',
    'v.g()  #= CALLS ?m/g(). ?n/g().',
  ],
  // A star import binds what its module gives, and nothing else.
  'star.py': [
    'from m import g',
    'g()  #= CALLS m/g().',
    'from quiet import *',
    'g()  #= CALLS m/g().',
    'from n import *',
    'g()  #= CALLS n/g().',
    'def late(): return g()  #= CALLS n/g().',
  ],
  'stars.py': [
    'from n import *',
    'g()  #= CALLS n/g().',
    'from m import g',
    'g()  #= CALLS m/g().',
  ],
  // Whether `fastlib` gives a g decides, and that is not in the workspace: never certain (decision 764).
  'gone.py': ['from m import g', 'from fastlib import *', 'g()  #= CALLS ?m/g().'],
  // An annotation that finds nothing where it stands is read when the module is done (PEP 649).
  'hints.py': ['def f(a: T, b: T = None) -> T: pass  #= USES_TYPE hints/T#', 'class T: pass'],
  // Up to Python 3.13 it reads m's T, from 3.14 on the class below (PEP 649): not certain.
  'dated.py': [
    'from m import T',
    'def f(a: T): pass  #= USES_TYPE ?dated/T# ?m/T#',
    'class T: pass',
    'def h(a: T): pass  #= USES_TYPE dated/T#',
  ],
  // A method's signature is read in the class body, though the method's own body does not see it.
  'ann.py': [
    'from m import T',
    'class K:',
    '    def f(self, a: T): pass  #= USES_TYPE ?ann/K#T# ?m/T#',
    '    class T: pass',
    '    def h(self, a: T): pass  #= ~USES_TYPE ann/K#T#',
  ],
  'future.py': [
    'from __future__ import annotations',
    'from m import T',
    'def f(a: T) -> T: return T  #= REFERENCES future/T#; USES_TYPE future/T#',
    'class T: pass',
  ],
  // What is behind `if TYPE_CHECKING:` binds a name for the types, and for the code that stands there.
  'checking.py': [
    'from typing import TYPE_CHECKING',
    'if TYPE_CHECKING:',
    '    from m import T',
    '    class P(T): pass  #= INHERITS_FROM m/T#',
    'else:',
    '    class T: pass',
    'def f(x: T): return T()  #= CALLS checking/T#; USES_TYPE m/T#',
  ],
  // A class body that names g `global` binds the module's g as it runs.
  'scope.py': [
    'def g(): return 1',
    'g()  #= CALLS scope/g().',
    'class K:',
    '    global g',
    '    a = g()  #= CALLS scope/g().',
    '    from m import g',
    '    b = g()  #= CALLS m/g().',
    'g()  #= CALLS m/g().',
    'def late(): return g()  #= CALLS m/g().',
  ],
  'loop.py': [
    'from flags import c',
    'def g(): return 1',
    "for _ in 'ab':",
    // The first turn, then the second.
    '    g()  #= CALLS ?loop/g(). ?m/g().',
    '    from m import g',
    // A loop variable is no def: nothing to name, and neither g above is it.
    'for g in (len, len):',
    "    g('ab')  #=",
  ],
  // What may not have run leaves the def above it: a loop's body, a match without `case _`, a loop's `else`
  // where the body breaks off, and a `try` that fails before its import or after it.
  'after.py': [
    'from flags import c',
    'def g(): return 1',
    'for _ in range(c):',
    '    from m import g',
    'g()  #= CALLS ?after/g(). ?m/g().',
    'def other(): return 1',
    'match c:',
    '    case True:',
    '        from m import other',
    'other()  #= CALLS ?after/other(). ?m/other().',
    'while c:',
    '    from m import wrap',
    '    break',
    'else:',
    '    def wrap(f): return 1',
    'wrap(1)  #= CALLS ?after/wrap(). ?m/wrap().',
    'def deco(f): return 1',
    'try:',
    '    if not c: raise ValueError',
    '    from m import deco',
    '    raise ValueError',
    'except ValueError:',
    '    deco(1)  #= CALLS ?after/deco(). ?m/deco().',
  ],
  'flow.py': [
    'from flags import c',
    'if c:',
    '    from m import g',
    'else:',
    '    from m import g',
    'g()  #= CALLS m/g().',
    'def g(): return 1',
    'g()  #= CALLS flow/g().',
    'try:',
    '    from m import wrap',
    'except Exception:',
    '    raise SystemExit',
    'wrap(1)  #= CALLS m/wrap().',
    'def wrap(f): return 2',
    'def len(x): return 1',
    'if c:',
    '    del len',
    "len('ab')  #= CALLS ?flow/len().",
    'match c:',
    '    case True:',
    '        from m import other',
    '    case _:',
    '        def other(): return 3',
    'other()  #= CALLS ?flow/other(). ?m/other().',
  ],
  // The import of a file of the workspace succeeds (decision 166); `fastlib` is there or not.
  'tries.py': [
    'try:',
    '    from m import g',
    'except ImportError:',
    '    def g(): return 1',
    'g()  #= CALLS m/g().',
    'class g: pass',
    'g()  #= CALLS tries/g#',
    'try:',
    '    from fastlib import h',
    'except ImportError:',
    '    def h(): return 1',
    'h()  #= CALLS ?tries/h().',
    'class h: pass',
    'h()  #= CALLS tries/h#',
  ],
  // `except ... as` deletes its name when the handler ends, whatever the handler bound it to (reference, 8.4).
  'caught.py': [
    'from flags import c',
    'from m import g, other, wrap',
    'try:',
    '    if c: raise ValueError',
    'except ValueError as g:',
    // The exception, which is no def.
    '    a = [g]  #=',
    'g()  #= CALLS m/g().',
    'def late(): return g()  #= CALLS m/g().',
    'try:',
    '    if c: raise ValueError',
    'except ValueError as other:',
    '    other = 1',
    'other()  #= CALLS m/other().',
    'try:',
    "    if c: raise ExceptionGroup('', [ValueError()])",
    'except* ValueError as wrap:',
    '    pass',
    'wrap(1)  #= CALLS m/wrap().',
  ],
  'has.py': ['class T:', '    def go(self): return 1'],
  // What `self` inherits comes from the base that the class statement read.
  'inherits.py': [
    'from has import T',
    'class B(T):',
    '    def f(self): return self.go()  #= CALLS has/T#go().',
    'class T:',
    '    def go(self): return 2',
  ],
  // And so for a base of the library: `abc.ABC` has no `go`, so T's is the next.
  'abstract.py': [
    'from abc import ABC',
    'from has import T',
    'class A(ABC, T):',
    '    def f(self): return self.go()  #= CALLS has/T#go().',
    'class ABC: pass',
  ],
  // The def, or what the loop left there: that has no name to link to, so the def alone is not the answer.
  'left.py': [
    'from flags import c',
    'def g(x): return 1',
    'if c:',
    '    for g in (len, len): pass',
    "g('ab')  #=",
  ],
  // The class statement may not have run: then the class body reads the module's.
  'own.py': [
    'from flags import c',
    'from m import T',
    'class K:',
    '    if c:',
    '        class T: pass',
    '    a = [T]  #= REFERENCES ?m/T# ?own/K#T#',
  ],
  // What stands in for an import has one SYMBOL with every def of its name: it is certain where only they count.
  'stands.py': [
    'def h(): return 0',
    'h()  #= CALLS stands/h().',
    'try:',
    '    from fastlib import h',
    'except ImportError:',
    '    def h(): return 1',
    '    h()  #= CALLS stands/h().',
    'h()  #= CALLS ?stands/h().',
    'def late(): return h()  #= CALLS ?stands/h().',
  ],
  // The one above the loop, or the fallback: with the library, the loop ends at the `break`.
  'looped.py': [
    'def h(): return 0',
    'for _ in (1,):',
    '    try:',
    '        from fastlib import h',
    '    except ImportError:',
    '        def h(): return 1',
    '    else:',
    '        break',
    'else:',
    '    h()  #= CALLS looped/h().',
  ],
  // And so for what a name is read through: the class it is, here.
  'member.py': [
    'class T:',
    '    def go(self): return 0',
    'T.go(1)  #= ~CALLS member/T#go().; REFERENCES member/T#',
    'try:',
    '    from fastlib import T',
    'except ImportError:',
    '    class T:',
    '        def go(self): return 1',
    '    T.go(1)  #= ~CALLS member/T#go().; REFERENCES member/T#',
    'T.go(1)  #= ~CALLS ?member/T#go().; REFERENCES ?member/T#',
  ],
  // After a `del` nothing has the name, whatever file the import was from, and under whatever name.
  'removed.py': [
    'try:',
    '    from m import g',
    'except ImportError:',
    '    def g(): return 1',
    'del g',
    'g()  #=',
    'from m import g as h',
    'del h',
    'h()  #=',
    'from n import g as h',
    'h()  #= CALLS n/g().',
  ],
};

const ROWS = Object.entries(WORKSPACE).flatMap(([path, lines]) =>
  lines.flatMap((text, i) => {
    const [line = '', links] = text.split(/ {2}#= ?/);
    return links === undefined ? [] : [[path, i + 1, line.trim(), links] as const];
  }),
);

interface Graph {
  readonly nodes: readonly GraphNode[];
  readonly edges: readonly GraphEdge[];
}

async function indexed(withTy: boolean): Promise<Graph> {
  const root = await mkdtemp(join(tmpdir(), 'cpg-python-order-'));
  const handles: SubprocessHandle[] = [];
  try {
    await Promise.all(
      Object.entries(WORKSPACE).map(async ([path, lines]) => {
        await mkdir(dirname(join(root, path)), { recursive: true });
        await writeFile(join(root, path), [...lines, ''].join('\n'));
      }),
    );
    const memory = createMemoryStore();
    const host = nodeProcessHost();
    const engine = createEngine(
      { version: '0', consumers: { inspect: false, store: 'memory', vscode: false } },
      {
        memoryStore: memory,
        processHost: {
          spawn(command, args, options) {
            const handle = host.spawn(command, args, options);
            handles.push(handle);
            return handle;
          },
        },
        locateTy: () => ({ kind: 'found', command: TY }),
        createTy,
      },
    );
    const session = await engine.connect(
      { host: 'localhost', port: 6382, graph: 'cpg' },
      { readOnly: false },
    );
    const { warnings } = await engine.index(
      {
        config: {
          root,
          resolve: {
            checker: { perFileMs: 60_000, perSiteMs: 20_000 },
            python: { checker: withTy ? 'fill' : 'off' },
          },
        },
        session,
        resumeFrom: null,
      },
      () => {},
      new AbortController().signal,
    );
    expect(warnings).toEqual([]);
    return await memory.readAll();
  } finally {
    for (const handle of handles) handle.kill();
    await rm(root, { recursive: true, force: true });
  }
}

/** What the line links to, written as its mark is. */
function linksOn({ nodes, edges }: Graph, path: string, row: number): string {
  const starting = new Set(
    nodes.flatMap((node) => {
      const at = readNodeLocation(node);
      const isHere = at.state === 'present' && at.value.range.startRow === row - 1;
      return isHere && node.id.startsWith(`file:${path}:`) ? [node.id] : [];
    }),
  );
  const links = new Map<string, Set<string>>();
  for (const { type = '', source, target, data } of edges) {
    const line = data?.['line'];
    const isOnRow =
      line === undefined
        ? starting.has(source)
        : line === row && source.startsWith(`file:${path}:`);
    if (!LINKS.has(type) || !isOnRow) continue;
    const doubt = data?.['status'] === 'ambiguous' ? '?' : '';
    const to = target.replace(/^`(.*)\.py`/, '$1').replace('site:python-stdlib`', 'builtin ');
    links.set(type, (links.get(type) ?? new Set()).add(`${doubt}${to}`));
  }
  return [...links]
    .map(([type, to]) => `${type} ${[...to].toSorted().join(' ')}`)
    .toSorted()
    .join('; ');
}

describe.each([
  ['python-path alone', false],
  ['python-path and the real ty (skipped when CPG_TY is not set)', true],
] as const)('the binding a Python name reaches: %s', (_title, withTy) => {
  const isSkipped = withTy && TY === '' && process.env['CI'] === undefined;
  let graph: Graph;
  beforeAll(async () => {
    if (!isSkipped) graph = await indexed(withTy);
  }, 120_000);

  it.skipIf(isSkipped).each(ROWS)('%s:%i %s', (path, row, _line, links) => {
    const said = links.split('; ').filter((link) => withTy || !link.startsWith('~'));
    expect(linksOn(graph, path, row)).toBe(said.map((link) => link.replace('~', '')).join('; '));
  });
});
