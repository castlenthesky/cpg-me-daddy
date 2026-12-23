// The function graph's node and edge rules added on 2026-12-22 (owner request: a function the graph
// leaves alone should be one nothing reaches, never one it could not see). Each expected value is worked
// by hand from functionGraph's doc comment, never from running it. The older rules are pinned in
// centrality.test.ts and uses.test.ts.
import type { GraphEdge, GraphNode, GraphPayload } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import { indexGraph } from './graph';
import { functionGraph } from './projection';

const at = (row: number): Record<string, unknown> => ({
  range: `${String(row)}:0-${String(row)}:20`,
});

function method(id: string, name: string, extra: Record<string, unknown> = {}): GraphNode {
  return { id, type: 'METHOD', name, data: { file: id.split('#')[0], ...at(1), ...extra } };
}
function typeDecl(id: string, kind: string | undefined): GraphNode {
  const data = { file: id.split('#')[0], ...at(1), ...(kind === undefined ? {} : { kind }) };
  return { id, type: 'TYPE_DECL', name: id.split('#')[1] ?? id, data };
}
const mod = (file: string): GraphNode => ({
  id: `M:${file}`,
  type: 'MODULE',
  name: file,
  data: { file, ...at(1) },
});
const edge = (
  source: string,
  type: string,
  target: string,
  data?: Record<string, unknown>,
): GraphEdge => (data === undefined ? { source, target, type } : { source, target, type, data });
const defines = (id: string): GraphEdge => edge(id, 'DEFINES', `S:${id}`);

/** A CALL in `scope` (`-`: no IN_SCOPE edge) resolved to `S:<callee>`. */
function call(
  id: string,
  scope: string,
  callee: string,
  status = 'resolved',
): [GraphNode, GraphEdge[]] {
  const node: GraphNode = { id, type: 'CALL', data: { file: 'a.ts', ...at(9) } };
  const edges = [edge(id, 'CALLS', `S:${callee}`, { status })];
  if (scope !== '-') edges.unshift(edge(id, 'IN_SCOPE', scope));
  return [node, edges];
}

function project(nodes: GraphNode[], edges: GraphEdge[]): ReturnType<typeof functionGraph> {
  const payload: GraphPayload = { seq: 0, nodes, edges };
  return functionGraph(indexGraph(payload));
}
const ids = (got: ReturnType<typeof functionGraph>): string[] => got.nodes.map((n) => n.id);

describe('functionGraph nodes: a TYPE_DECL of a kind nothing calls is left out', () => {
  it('interface, type_alias and enum are out; class, dataclass, protocol and no kind stay', () => {
    const decls = [
      typeDecl('a.ts#C', 'class'),
      typeDecl('a.ts#D', 'dataclass'),
      typeDecl('a.ts#E', 'enum'),
      typeDecl('a.ts#I', 'interface'),
      typeDecl('a.ts#N', undefined),
      typeDecl('a.ts#P', 'protocol'),
      typeDecl('a.ts#T', 'type_alias'),
    ];
    const f = method('a.ts#f', 'f');
    const [c1, e1] = call('c1', 'a.ts#f', 'a.ts#I'); // to an interface: callee-not-function
    const [c2, e2] = call('c2', 'a.ts#f', 'a.ts#C'); // to a class: f -> C
    const [c3, e3] = call('c3', 'a.ts#f', 'a.ts#E'); // to an enum: callee-not-function
    const got = project(
      [...decls, f, c1, c2, c3],
      [...decls.map((d) => defines(d.id)), defines(f.id), ...e1, ...e2, ...e3],
    );
    // C 0, D 1, N 2, P 3, f 4.
    expect(ids(got)).toStrictEqual(['a.ts#C', 'a.ts#D', 'a.ts#N', 'a.ts#P', 'a.ts#f']);
    expect(got.out).toStrictEqual([[], [], [], [], [0]]);
    expect(got.skipped).toStrictEqual({ CALLS: { 'callee-not-function': 2 } });
  });
});

describe('functionGraph: a MODULE is the caller of its top-level code', () => {
  it('a call or a use at module level is an edge from the MODULE; a MODULE with no edge is no node', () => {
    const f = method('a.ts#f', 'f');
    const g = method('a.ts#g', 'g');
    const K = typeDecl('a.ts#K', 'class');
    const modules = [mod('a.ts'), mod('b.ts'), mod('c.ts'), mod('d.ts'), mod('e.ts')];
    const [c1, e1] = call('c1', 'M:a.ts', 'a.ts#f'); // a.ts -> f
    const [c2, e2] = call('c2', 'M:a.ts', 'a.ts#f'); // again: one edge
    const [c3, e3] = call('c3', 'M:c.ts', 'x', 'external'); // nothing usable: external, c.ts no node
    const [c4, e4] = call('c4', 'a.ts#K', 'a.ts#g'); // in a class body: outside-function
    const [c5, e5] = call('c5', '-', 'a.ts#g'); // no IN_SCOPE edge: outside-function
    const use = edge('M:d.ts', 'REFERENCES', 'S:a.ts#g', {
      line: 3,
      column: 4,
      status: 'resolved',
    });
    const got = project(
      [...modules, f, g, K, c1, c2, c3, c4, c5],
      [defines(f.id), defines(g.id), defines(K.id), ...e1, ...e2, ...e3, ...e4, ...e5, use],
    );
    // M:a.ts 0, M:d.ts 1, K 2, f 3, g 4 (`M` before `a` in code-unit order); b.ts, c.ts and e.ts give
    // no edge.
    expect(ids(got)).toStrictEqual(['M:a.ts', 'M:d.ts', 'a.ts#K', 'a.ts#f', 'a.ts#g']);
    expect(got.out).toStrictEqual([[3], [4], [], [], []]);
    expect(got.skipped).toStrictEqual({ CALLS: { external: 1, 'outside-function': 2 } });
  });

  it('a MODULE that is only a callee stays callee-not-function and is no node', () => {
    const f = method('a.ts#f', 'f');
    const [c1, e1] = call('c1', 'a.ts#f', 'b.ts');
    const got = project(
      [mod('b.ts'), f, c1],
      [defines(f.id), edge('M:b.ts', 'DEFINES', 'S:b.ts'), ...e1],
    );
    expect(ids(got)).toStrictEqual(['a.ts#f']);
    expect(got.out).toStrictEqual([[]]);
    expect(got.skipped).toStrictEqual({ CALLS: { 'callee-not-function': 1 } });
  });
});

describe('functionGraph: round two (test review of the 2026-12-22 rules)', () => {
  // A MODULE is a node only as an edge's source: a module-level call that ends callee-not-function, and
  // a module-level use that is refused, make none. A module-level call to a class is an edge.
  it('a MODULE whose calls and uses give no edge is no node; one that calls a class is', () => {
    const I = typeDecl('a.ts#I', 'interface');
    const K = typeDecl('a.ts#K', 'class');
    const f = method('a.ts#f', 'f');
    const [c1, e1] = call('c1', 'M:e.ts', 'a.ts#I'); // e.ts: callee-not-function, no node
    const [c2, e2] = call('c2', 'M:k.ts', 'a.ts#K'); // k.ts -> K
    // Refused: an unresolved read (an ambiguous one reaches its candidates since 2026-12-22).
    const refused = edge('M:u.ts', 'REFERENCES', 'S:a.ts#f', {
      line: 2,
      column: 0,
      status: 'unresolved',
    });
    const got = project(
      [mod('e.ts'), mod('k.ts'), mod('u.ts'), I, K, f, c1, c2],
      [defines(I.id), defines(K.id), defines(f.id), ...e1, ...e2, refused],
    );
    // M:k.ts 0, K 1, f 2.
    expect(ids(got)).toStrictEqual(['M:k.ts', 'a.ts#K', 'a.ts#f']);
    expect(got.out).toStrictEqual([[1], [], []]);
    expect(got.skipped).toStrictEqual({
      CALLS: { 'callee-not-function': 1 },
      REFERENCES: { unresolved: 1 },
    });
  });

  // The FIRST DECLARES source decides, eligible or not; and only `inline: true` is inline.
  it('an inline METHOD first declared by a node left out gets no edge from a later declarer', () => {
    const I = typeDecl('a.ts#I', 'interface');
    const outer = method('a.ts#outer', 'outer');
    const made = method('a.ts#I.make', 'make', { inline: true });
    const notInline = method('a.ts#outer.no', 'no', { inline: false });
    const truthy = method('a.ts#outer.yes', 'yes', { inline: 'true' });
    const got = project(
      [I, outer, made, notInline, truthy],
      [
        edge('a.ts#I', 'DECLARES', made.id),
        edge('a.ts#outer', 'DECLARES', made.id),
        edge('a.ts#outer', 'DECLARES', notInline.id),
        edge('a.ts#outer', 'DECLARES', truthy.id),
      ],
    );
    // I.make 0, outer 1, outer.no 2, outer.yes 3: no edge at all.
    expect(ids(got)).toStrictEqual([
      'a.ts#I.make',
      'a.ts#outer',
      'a.ts#outer.no',
      'a.ts#outer.yes',
    ]);
    expect(got.out).toStrictEqual([[], [], [], []]);
  });

  // A TYPE_DECL whose id is a METHOD's is no node, so it gives no constructor edge either.
  it('a TYPE_DECL that shares a METHOD id is the METHOD, and takes no constructor edge', () => {
    const fn = method('a.ts#X', 'X');
    const decl = typeDecl('a.ts#X', 'class');
    const ctor = method('a.ts#X.constructor', 'constructor');
    const got = project([fn, decl, ctor], [edge('a.ts#X', 'DECLARES', ctor.id)]);
    expect(got.nodes[0]).toBe(fn);
    expect(ids(got)).toStrictEqual(['a.ts#X', 'a.ts#X.constructor']);
    expect(got.out).toStrictEqual([[], []]);
  });
});

describe('functionGraph: an inline function is reached from where it is defined', () => {
  it('its first DECLARES source gives the edge when that is a METHOD, a kept TYPE_DECL or a MODULE', () => {
    const outer = method('a.ts#outer', 'outer');
    const named = method('a.ts#named', 'named'); // declared by the MODULE, not inline: no edge
    const cb = method('a.ts#outer.cb', 'map()', { inline: true, kind: 'lambda' });
    const top = method('a.ts#top', 'then()', { inline: true, kind: 'lambda' });
    const K = typeDecl('a.ts#K', 'class');
    const field = method('a.ts#K.onUnload', 'onUnload', { inline: true });
    const I = typeDecl('a.ts#I', 'interface');
    const ifield = method('a.ts#I.make', 'make', { inline: true }); // its definer is left out: no edge
    const orphan = method('a.ts#orphan', 'orphan', { inline: true }); // nothing DECLARES it: no edge
    const second = method('a.ts#outer.two', 'two', { inline: true }); // first DECLARES: outer
    const got = project(
      [mod('a.ts'), outer, named, cb, top, K, field, I, ifield, orphan, second],
      [
        edge('M:a.ts', 'DECLARES', 'a.ts#outer'),
        edge('M:a.ts', 'DECLARES', 'a.ts#named'),
        edge('a.ts#outer', 'DECLARES', 'a.ts#outer.cb'),
        edge('M:a.ts', 'DECLARES', 'a.ts#top'),
        edge('a.ts#K', 'DECLARES', 'a.ts#K.onUnload'),
        edge('a.ts#I', 'DECLARES', 'a.ts#I.make'),
        edge('a.ts#outer', 'DECLARES', 'a.ts#outer.two'),
        edge('a.ts#K', 'DECLARES', 'a.ts#outer.two'),
      ],
    );
    // M:a.ts 0, I.make 1, K 2, K.onUnload 3, named 4, orphan 5, outer 6, outer.cb 7, outer.two 8, top 9.
    expect(ids(got)).toStrictEqual([
      'M:a.ts',
      'a.ts#I.make',
      'a.ts#K',
      'a.ts#K.onUnload',
      'a.ts#named',
      'a.ts#orphan',
      'a.ts#outer',
      'a.ts#outer.cb',
      'a.ts#outer.two',
      'a.ts#top',
    ]);
    expect(got.out).toStrictEqual([[9], [], [3], [], [], [], [7, 8], [], [], []]);
    expect(got.skipped).toStrictEqual({ CALLS: {} });
  });

  it('an inline function that its definer also calls is one edge', () => {
    const outer = method('a.ts#outer', 'outer');
    const iife = method('a.ts#outer.$iife', '$iife', { inline: true, kind: 'lambda' });
    const [c1, e1] = call('c1', 'a.ts#outer', 'a.ts#outer.$iife');
    const got = project(
      [outer, iife, c1],
      [edge('a.ts#outer', 'DECLARES', iife.id), defines(iife.id), ...e1],
    );
    expect(ids(got)).toStrictEqual(['a.ts#outer', 'a.ts#outer.$iife']);
    expect(got.out).toStrictEqual([[1], []]);
  });
});

describe('functionGraph: constructing a class runs its constructor', () => {
  it('a kept TYPE_DECL gets an edge to each METHOD it DECLARES named constructor or __init__', () => {
    const C = typeDecl('a.ts#C', 'class');
    const ctor = method('a.ts#C.constructor', 'constructor');
    const m = method('a.ts#C.m', 'm'); // not a constructor: no edge
    const K = typeDecl('b.py#K', undefined);
    const init = method('b.py#K.__init__', '__init__');
    const I = typeDecl('a.ts#I', 'interface');
    const sig = method('a.ts#I.constructor', 'constructor', { bodiless: true }); // I is left out: no edge
    const loose = method('a.ts#constructor', 'constructor'); // the MODULE DECLARES it: no edge
    const got = project(
      [mod('a.ts'), C, ctor, m, K, init, I, sig, loose],
      [
        edge('a.ts#C', 'DECLARES', ctor.id),
        edge('a.ts#C', 'DECLARES', m.id),
        edge('b.py#K', 'DECLARES', init.id),
        edge('a.ts#I', 'DECLARES', sig.id),
        edge('M:a.ts', 'DECLARES', loose.id),
      ],
    );
    // C 0, C.constructor 1, C.m 2, I.constructor 3, constructor 4, K 5, K.__init__ 6.
    expect(ids(got)).toStrictEqual([
      'a.ts#C',
      'a.ts#C.constructor',
      'a.ts#C.m',
      'a.ts#I.constructor',
      'a.ts#constructor',
      'b.py#K',
      'b.py#K.__init__',
    ]);
    expect(got.out).toStrictEqual([[1], [], [], [], [], [6], []]);
  });

  it('a call to the class and its constructor edge: caller -> class -> constructor', () => {
    const f = method('a.ts#f', 'f');
    const C = typeDecl('a.ts#C', 'class');
    const ctor = method('a.ts#C.constructor', 'constructor');
    const [c1, e1] = call('c1', 'a.ts#f', 'a.ts#C');
    const got = project(
      [f, C, ctor, c1],
      [defines(f.id), defines(C.id), edge(C.id, 'DECLARES', ctor.id), ...e1],
    );
    // C 0, C.constructor 1, f 2.
    expect(got.out).toStrictEqual([[1], [], [0]]);
  });
});

/** C inherits from the class that DEFINES `S:<base>`. */
const inherits = (c: string, base: string, relation = 'extends'): GraphEdge =>
  edge(c, 'INHERITS_FROM', `S:${base}`, { relation });

describe('functionGraph: a call that reaches a method may run its override (dispatch)', () => {
  it('each ancestor method of the same name gives the edge ancestor.m -> override, through every level', () => {
    const B = typeDecl('a.py#B', undefined);
    const C = typeDecl('a.py#C', undefined);
    const D = typeDecl('a.py#D', undefined);
    const bm = method('a.py#B.m', 'm');
    const cm = method('a.py#C.m', 'm');
    const cn = method('a.py#C.n', 'n'); // B declares no n: no edge
    const dm = method('a.py#D.m', 'm');
    const got = project(
      [B, C, D, bm, cm, cn, dm],
      [
        defines(B.id),
        defines(C.id),
        edge(B.id, 'DECLARES', bm.id),
        edge(C.id, 'DECLARES', cm.id),
        edge(C.id, 'DECLARES', cn.id),
        edge(D.id, 'DECLARES', dm.id),
        inherits(C.id, B.id),
        inherits(D.id, C.id),
      ],
    );
    // a.py#B 0, a.py#B.m 1, a.py#C 2, a.py#C.m 3, a.py#C.n 4, a.py#D 5, a.py#D.m 6.
    expect(ids(got)).toStrictEqual([
      'a.py#B',
      'a.py#B.m',
      'a.py#C',
      'a.py#C.m',
      'a.py#C.n',
      'a.py#D',
      'a.py#D.m',
    ]);
    // B.m -> C.m and D.m; C.m -> D.m.
    expect(got.out).toStrictEqual([[], [3, 6], [], [6], [], [], []]);
  });

  it('a base no class DEFINES (an external one) gives nothing; a cycle ends', () => {
    const C = typeDecl('a.py#C', undefined);
    const cm = method('a.py#C.m', 'm');
    const P = typeDecl('b.py#P', undefined);
    const Q = typeDecl('b.py#Q', undefined);
    const pm = method('b.py#P.m', 'm');
    const qm = method('b.py#Q.m', 'm');
    const got = project(
      [C, cm, P, Q, pm, qm],
      [
        edge(C.id, 'DECLARES', cm.id),
        inherits(C.id, 'site:python-stdlib`dict#'),
        defines(P.id),
        defines(Q.id),
        edge(P.id, 'DECLARES', pm.id),
        edge(Q.id, 'DECLARES', qm.id),
        inherits(P.id, Q.id),
        inherits(Q.id, P.id),
      ],
    );
    // a.py#C 0, a.py#C.m 1, b.py#P 2, b.py#P.m 3, b.py#Q 4, b.py#Q.m 5.
    expect(got.out).toStrictEqual([[], [], [], [5], [], [3]]);
  });

  it('an interface is no node, but the method it declares reaches what implements it', () => {
    const I = typeDecl('a.ts#I', 'interface');
    const sig = method('a.ts#I.run', 'run', { bodiless: true });
    const C = typeDecl('a.ts#C', 'class');
    const run = method('a.ts#C.run', 'run');
    const got = project(
      [I, sig, C, run],
      [
        defines(I.id),
        edge(I.id, 'DECLARES', sig.id),
        edge(C.id, 'DECLARES', run.id),
        inherits(C.id, I.id, 'implements'),
      ],
    );
    // a.ts#C 0, a.ts#C.run 1, a.ts#I.run 2.
    expect(ids(got)).toStrictEqual(['a.ts#C', 'a.ts#C.run', 'a.ts#I.run']);
    expect(got.out).toStrictEqual([[], [], [1]]);
  });
});

/** A Python METHOD whose decorators start `rows` above its name's row 10 (0: none). */
const py = (id: string, name: string, rows: number): GraphNode =>
  method(id, name, {
    range: `${String(10 - rows)}:0-12:0`,
    name_range: `10:4-10:${String(4 + name.length)}`,
  });

it('a decorated METHOD or a __x__ METHOD gets the edge definer -> it; a plain one does not', () => {
  const K = typeDecl('b.py#K', undefined);
  const tool = py('b.py#tool', 'tool', 1); // @agent.tool
  const route = py('b.py#route', 'route', 3); // a decorator over three lines
  const plain = py('b.py#plain', 'plain', 0);
  const prop = py('b.py#K.size', 'size', 1); // @property
  const str = py('b.py#K.__str__', '__str__', 0);
  const priv = py('b.py#K.__hidden', '__hidden', 0); // name-mangled, not a dunder
  const getattr = py('b.py#__getattr__', '__getattr__', 0); // a module's own
  const got = project(
    [mod('b.py'), K, tool, route, plain, prop, str, priv, getattr],
    [
      edge('M:b.py', 'DECLARES', tool.id),
      edge('M:b.py', 'DECLARES', route.id),
      edge('M:b.py', 'DECLARES', plain.id),
      edge('M:b.py', 'DECLARES', getattr.id),
      edge(K.id, 'DECLARES', prop.id),
      edge(K.id, 'DECLARES', str.id),
      edge(K.id, 'DECLARES', priv.id),
    ],
  );
  // M:b.py 0, b.py#K 1, b.py#K.__hidden 2, b.py#K.__str__ 3, b.py#K.size 4, b.py#__getattr__ 5,
  // b.py#plain 6, b.py#route 7, b.py#tool 8.
  expect(ids(got)).toStrictEqual([
    'M:b.py',
    'b.py#K',
    'b.py#K.__hidden',
    'b.py#K.__str__',
    'b.py#K.size',
    'b.py#__getattr__',
    'b.py#plain',
    'b.py#route',
    'b.py#tool',
  ]);
  expect(got.out).toStrictEqual([[5, 7, 8], [3, 4], [], [], [], [], [], [], []]);
});

describe('functionGraph: Python runs a decorated function and a dunder through its definer', () => {
  it("the rules are Python's: a .ts METHOD whose range starts above its name gets nothing", () => {
    const f = method('a.ts#f', 'f', { range: '9:0-12:0', name_range: '10:9-10:10' });
    const s = method('a.ts#__str__', '__str__');
    const got = project(
      [mod('a.ts'), f, s],
      [edge('M:a.ts', 'DECLARES', f.id), edge('M:a.ts', 'DECLARES', s.id)],
    );
    expect(ids(got)).toStrictEqual(['a.ts#__str__', 'a.ts#f']);
    expect(got.out).toStrictEqual([[], []]);
  });
});

describe('functionGraph: an ambiguous call may reach each of its candidates (2026-12-22)', () => {
  it('each candidate is an edge, and the call still counts once as ambiguous', () => {
    const f = method('a.ts#f', 'f');
    const g = method('a.ts#g', 'g');
    const h = method('a.ts#h', 'h');
    const node: GraphNode = { id: 'c1', type: 'CALL', data: { file: 'a.ts', ...at(9) } };
    const got = project(
      [f, g, h, node],
      [
        defines(g.id),
        defines(h.id),
        edge('c1', 'IN_SCOPE', f.id),
        edge('c1', 'CALLS', `S:${g.id}`, { status: 'ambiguous' }),
        edge('c1', 'CALLS', `S:${h.id}`, { status: 'ambiguous' }),
      ],
    );
    // a.ts#f 0, a.ts#g 1, a.ts#h 2.
    expect(got.out).toStrictEqual([[1, 2], [], []]);
    expect(got.skipped).toStrictEqual({ CALLS: { ambiguous: 1 } });
  });

  it('an unresolved or external edge still gives nothing', () => {
    const f = method('a.ts#f', 'f');
    const g = method('a.ts#g', 'g');
    const [c1, e1] = call('c1', f.id, g.id, 'unresolved');
    const [c2, e2] = call('c2', f.id, g.id, 'external');
    const got = project([f, g, c1, c2], [defines(g.id), ...e1, ...e2]);
    expect(got.out).toStrictEqual([[], []]);
    expect(got.skipped).toStrictEqual({ CALLS: { unresolved: 1, external: 1 } });
  });
});

describe('functionGraph: round two (test review of the override, decorated and dunder rules)', () => {
  it('an interface extending an interface: I.run -> J.run; two same-name methods on a base: an edge from each', () => {
    const I = typeDecl('a.ts#I', 'interface');
    const J = typeDecl('a.ts#J', 'interface');
    const irun = method('a.ts#I.run', 'run', { bodiless: true });
    const jrun = method('a.ts#J.run', 'run', { bodiless: true });
    const B = typeDecl('b.py#B', undefined);
    const m1 = method('b.py#B.m1', 'm'); // an @overload
    const m2 = method('b.py#B.m2', 'm'); // the implementation
    const C = typeDecl('b.py#C', undefined);
    const cm = method('b.py#C.m', 'm');
    const got = project(
      [I, J, irun, jrun, B, m1, m2, C, cm],
      [
        defines(I.id),
        defines(B.id),
        edge(I.id, 'DECLARES', irun.id),
        edge(J.id, 'DECLARES', jrun.id),
        inherits(J.id, I.id),
        edge(B.id, 'DECLARES', m1.id),
        edge(B.id, 'DECLARES', m2.id),
        edge(C.id, 'DECLARES', cm.id),
        inherits(C.id, B.id),
      ],
    );
    // a.ts#I.run 0, a.ts#J.run 1, b.py#B 2, b.py#B.m1 3, b.py#B.m2 4, b.py#C 5, b.py#C.m 6.
    expect(ids(got)).toStrictEqual([
      'a.ts#I.run',
      'a.ts#J.run',
      'b.py#B',
      'b.py#B.m1',
      'b.py#B.m2',
      'b.py#C',
      'b.py#C.m',
    ]);
    expect(got.out).toStrictEqual([[1], [], [], [6], [6], [], []]);
  });

  it('a .pyi file is Python too: its decorated METHOD and its dunder get the edge', () => {
    const dec = py('s.pyi#f', 'f', 1);
    const dun = py('s.pyi#__getattr__', '__getattr__', 0);
    const got = project(
      [mod('s.pyi'), dec, dun],
      [edge('M:s.pyi', 'DECLARES', dec.id), edge('M:s.pyi', 'DECLARES', dun.id)],
    );
    // M:s.pyi 0, s.pyi#__getattr__ 1, s.pyi#f 2.
    expect(got.out).toStrictEqual([[1, 2], [], []]);
  });
});

/** A REFERENCES or USES_TYPE edge from `from` to `S:<to>`, at one place. */
const use = (from: string, type: string, to: string, status = 'resolved'): GraphEdge =>
  edge(from, type, `S:${to}`, { status, line: 1, column: 0 });

// 2026-12-22 (owner request): a class used without a call is used. A REFERENCES edge (the class read
// as a value) or a USES_TYPE edge (the class named as a type) whose definer is a kept class gives the
// edge user -> class, from a METHOD, a TYPE_DECL or a MODULE; for an ambiguous one, each candidate.
describe('functionGraph: a class read as a value or named as a type is used', () => {
  it('value and type uses, from a METHOD, a class and a module; an interface and a function give none', () => {
    const f = method('a.py#f', 'f');
    const g = method('a.py#g', 'g');
    const Box = typeDecl('a.py#Box', undefined);
    const Lid = typeDecl('a.py#Lid', undefined);
    const Holder = typeDecl('a.py#Holder', undefined);
    const I = typeDecl('a.ts#I', 'interface');
    const got = project(
      [mod('a.py'), f, g, Box, Lid, Holder, I],
      [
        defines(Box.id),
        defines(Lid.id),
        defines(I.id),
        defines(g.id),
        use(f.id, 'REFERENCES', Box.id), // isinstance(x, Box)
        use(f.id, 'USES_TYPE', Lid.id), // def f(x: Lid)
        use(Holder.id, 'USES_TYPE', Box.id), // class Holder: box: Box
        use(Holder.id, 'USES_TYPE', Holder.id), // a field of its own class: no edge
        use('M:a.py', 'USES_TYPE', Lid.id), // x: Lid = ...
        use(f.id, 'USES_TYPE', I.id), // an interface is no node
        use(f.id, 'USES_TYPE', g.id), // a function named as a type: no type use
      ],
    );
    // M:a.py 0, a.py#Box 1, a.py#Holder 2, a.py#Lid 3, a.py#f 4, a.py#g 5.
    expect(ids(got)).toStrictEqual([
      'M:a.py',
      'a.py#Box',
      'a.py#Holder',
      'a.py#Lid',
      'a.py#f',
      'a.py#g',
    ]);
    expect(got.out).toStrictEqual([[3], [], [1], [], [1, 3], []]);
  });

  it('a user that is no node (an interface) gives none; an ambiguous REFERENCES reaches its class and its function', () => {
    const f = method('a.py#f', 'f');
    const g = method('a.py#g', 'g');
    const Box = typeDecl('a.py#Box', undefined);
    const I = typeDecl('a.ts#I', 'interface');
    const got = project(
      [f, g, Box, I],
      [
        defines(Box.id),
        defines(g.id),
        use(I.id, 'USES_TYPE', Box.id), // an interface's field typed Box: no node, no edge
        use(f.id, 'REFERENCES', Box.id, 'ambiguous'),
        use(f.id, 'REFERENCES', g.id, 'ambiguous'),
      ],
    );
    // a.py#Box 0, a.py#f 1, a.py#g 2 (the interface is no node).
    expect(ids(got)).toStrictEqual(['a.py#Box', 'a.py#f', 'a.py#g']);
    expect(got.out).toStrictEqual([[], [0, 2], []]);
  });

  it('an ambiguous type use reaches each candidate; an unresolved one nothing', () => {
    const f = method('a.py#f', 'f');
    const A = typeDecl('a.py#A', undefined);
    const B = typeDecl('a.py#B', undefined);
    const C = typeDecl('a.py#C', undefined);
    const g = method('a.py#g', 'g');
    const got = project(
      [f, A, B, C, g],
      [
        defines(A.id),
        defines(B.id),
        defines(C.id),
        defines(g.id),
        use(f.id, 'USES_TYPE', A.id, 'ambiguous'),
        use(f.id, 'USES_TYPE', B.id, 'ambiguous'),
        use(f.id, 'USES_TYPE', C.id, 'unresolved'),
        // A function is never a type use, ambiguous or not.
        use(f.id, 'USES_TYPE', g.id, 'ambiguous'),
      ],
    );
    // a.py#A 0, a.py#B 1, a.py#C 2, a.py#f 3, a.py#g 4.
    expect(got.out).toStrictEqual([[], [], [], [0, 1], []]);
  });
});
