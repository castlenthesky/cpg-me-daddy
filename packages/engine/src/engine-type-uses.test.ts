// USES_TYPE (2026-12-22, owner request: a class named as a type is used, though nothing runs it), end
// to end through createEngine, the memory store and the default resolvers. The rule: a name written as
// a type (an annotation of a parameter, a return, a variable or a field, a type alias's value) USES_TYPE
// the class that name binds, from the METHOD whose signature or body writes it, else the TYPE_DECL whose
// body does, else the MODULE. A name that binds no class of the workspace (a typing name, a builtin, a
// function) has none. It is never a CALLS or a REFERENCES edge: an annotation runs nothing.
//
// Each source line is followed by its expected edges. `«` stands just before each name that is a type
// use with an edge, is taken out before the file is written, and gives the edge's line and column.
// Every target is read off the sources here by the Python reference, never off a run.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { GraphPayload } from '@cpg/model';
import { createMemoryStore } from '@cpg/sink';
import { afterAll, describe, expect, it } from 'vitest';
import { createEngine } from './engine';
import type { StoreTarget } from './port';

const TARGET: StoreTarget = { host: 'localhost', port: 6382, graph: 'cpg' };
const HEADLESS = { inspect: false, store: 'memory', vscode: false } as const;

/** A source line, then `<from> -> <to>` for each `«` in it, in order. */
type Line = string | readonly [line: string, ...edges: string[]];
type Workspace = Readonly<Record<string, readonly Line[]>>;

const MARK = '«';
const textOf = (line: Line): string => (typeof line === 'string' ? line : line[0]);
const edgesOf = (line: Line): readonly string[] => (typeof line === 'string' ? [] : line.slice(1));

/** `<line>:<column> <from> -> <to>` of each mark of `lines`. */
function expectedOf(lines: readonly Line[]): string[] {
  return lines.flatMap((line, row) => {
    const parts = textOf(line).split(MARK);
    const edges = edgesOf(line);
    // One mark may carry several edges (an ambiguous place); otherwise one edge per mark.
    const marks = parts.length - 1;
    if (marks !== edges.length && marks !== 1) throw new Error(`marks of ${textOf(line)}`);
    return edges.map((edge, i) => {
      const column = parts.slice(0, Math.min(i, marks - 1) + 1).join('').length;
      return `${String(row + 1)}:${String(column)} ${edge}`;
    });
  });
}

const roots: string[] = [];
afterAll(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});

async function graphOf(files: Workspace): Promise<GraphPayload> {
  const root = await mkdtemp(join(tmpdir(), 'cpg-type-uses-'));
  roots.push(root);
  await Promise.all(
    Object.entries(files).map(async ([rel, lines]) => {
      const abs = join(root, ...rel.split('/'));
      await mkdir(dirname(abs), { recursive: true });
      await writeFile(abs, `${lines.map((l) => textOf(l).replaceAll(MARK, '')).join('\n')}\n`);
    }),
  );
  const memory = createMemoryStore();
  const engine = createEngine({ version: '0', consumers: HEADLESS }, { memoryStore: memory });
  const session = await engine.connect(TARGET, { readOnly: false });
  const report = await engine.index(
    { config: { root }, session, resumeFrom: null },
    () => {},
    new AbortController().signal,
  );
  expect(report.warnings).toEqual([]);
  return memory.readAll();
}

/** Every `type` edge from `file`, as expectedOf writes it; a status but `resolved` is added. */
function edgesIn(graph: GraphPayload, file: string, type: string): string[] {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  return graph.edges
    .filter((e) => e.type === type && byId.get(e.source)?.data?.['file'] === file)
    .map((e) => {
      const from = byId.get(e.source);
      const status = e.data?.['status'] === 'resolved' ? '' : ` ${String(e.data?.['status'])}`;
      const line = Number(e.data?.['line']);
      const column = Number(e.data?.['column']);
      const holder = from?.type === 'MODULE' ? '$root' : String(from?.data?.['name']);
      const target = String(byId.get(e.target)?.data?.['fqn']).replaceAll('`', '');
      return { line, column, text: `${line}:${column} ${holder} -> ${target}${status}` };
    })
    .toSorted((a, b) => a.line - b.line || a.column - b.column)
    .map(({ text }) => text);
}

async function read(files: Workspace) {
  const graph = await graphOf(files);
  const got = Object.fromEntries(
    Object.keys(files).map((f) => [f, edgesIn(graph, f, 'USES_TYPE')]),
  );
  const want = Object.fromEntries(
    Object.entries(files).map(([f, lines]) => [f, expectedOf(lines)]),
  );
  return { graph, got, want };
}

const PY_LIB: readonly Line[] = ['class Box: ...', 'class Lid: ...', 'def helper(): ...'];

describe('Python: a class named as a type', () => {
  it('parameters, returns, variables, fields and a type alias, through subscripts, unions and modules', async () => {
    const { got, want } = await read({
      'lib.py': PY_LIB,
      'use.py': [
        'from typing import Optional, Annotated',
        'from lib import Box, Lid, helper',
        'import lib',
        [
          'def f(a: «Box, b: list[«Lid] = [], *args: «Box) -> Optional[lib.«Lid]: ...',
          'f -> lib.py/Box#',
          'f -> lib.py/Lid#',
          'f -> lib.py/Box#',
          'f -> lib.py/Lid#',
        ],
        ['x: «Box | None = Box()', '$root -> lib.py/Box#'],
        'class Holder:',
        ['    lid: «Lid', 'Holder -> lib.py/Lid#'],
        ['    def m(self, other: «Holder) -> «Box:', 'm -> use.py/Holder#', 'm -> lib.py/Box#'],
        ['        local: «Lid = self.lid', 'm -> lib.py/Lid#'],
        '        return Box()',
        ['def g(a: Annotated[«Box, 1]) -> None: ...', 'g -> lib.py/Box#'],
        ['type Pair = tuple[«Box, «Lid]', '$root -> lib.py/Box#', '$root -> lib.py/Lid#'],
      ],
    });
    expect(got).toEqual(want);
  });

  it('no edge: a typing name, a builtin, a function, a string annotation (not read yet), a default', async () => {
    const { graph, got, want } = await read({
      'lib.py': PY_LIB,
      'use.py': [
        'from typing import Any',
        'from lib import Box, helper',
        'def a(x: Any, y: int, z: helper) -> str: ...',
        'def b(x: "Box") -> None: ...',
        'def c(x=Box): ...',
      ],
    });
    expect(got).toEqual(want);
    // `x=Box` reads the class as a value, where the def stands: a REFERENCES edge, never a type use.
    expect(edgesIn(graph, 'use.py', 'REFERENCES')).toEqual(['5:8 $root -> lib.py/Box#']);
  });

  it('an import that may fail beside a fallback class: ambiguous, as a call there is', async () => {
    const { got, want } = await read({
      'use.py': [
        'try:',
        '    from fancy import Box',
        'except ImportError:',
        '    class Box: ...',
        ['def f(x: «Box): ...', 'f -> use.py/Box# ambiguous'],
      ],
    });
    expect(got).toEqual(want);
  });

  it('a builtin name a star import may bind is answered as a call there is: refused, no edge', async () => {
    const { graph, got, want } = await read({
      'lib.py': ["__all__ = ['int']", 'class int: ...'],
      // python-path never guesses between the builtin and the star's name (reason `wildcard`), for
      // `int()` and for an annotation alike.
      'use.py': ['from lib import *', 'def h(a: int):', '    return int()'],
    });
    expect(got).toEqual(want);
    const call = graph.nodes.find((n) => n.type === 'CALL' && n.data?.['callee_name'] === 'int');
    expect([call?.data?.['resolution_status'], call?.data?.['resolution_reason']]).toEqual([
      'unresolved',
      'wildcard',
    ]);
  });

  it("a nested def's annotation is read where the def stands: the module's class, never past a local one", async () => {
    const { got, want } = await read({
      'lib.py': PY_LIB,
      'use.py': [
        'from lib import Box',
        'def outer():',
        ['    def inner(a: «Box): ...', 'inner -> lib.py/Box#'],
        '    return inner',
        'def shadowed():',
        '    class Box: ...',
        // A class local to the outer function: python-path answers a local name no-definition, as it
        // does a call there, so no edge; and never one to the module's Box.
        '    def inner2(a: Box): ...',
        '    return inner2',
      ],
    });
    expect(got).toEqual(want);
  });

  it('an annotation is no call and no value read', async () => {
    const { graph } = await read({
      'lib.py': PY_LIB,
      'use.py': ['from lib import Box', ['def f(a: «Box) -> None: ...', 'f -> lib.py/Box#']],
    });
    expect(edgesIn(graph, 'use.py', 'REFERENCES')).toEqual([]);
    const calls = graph.edges.filter((e) => e.type === 'CALLS');
    expect(calls).toEqual([]);
  });
});
