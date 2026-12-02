// The indexed graph MemoryStore holds (controller decision 167, BMO-153). Expected values come from
// IndexedGraph's and createIndexedGraph's doc comments: the payload read back is the one the same
// changes give on a GraphPayload's arrays (C-MODEL I-7's order: survivors keep their relative order,
// an updated node keeps its index, a new one appends).

import type { GraphEdge, GraphNode, GraphPayload } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import { createIndexedGraph, entryKey, type NodeSlot } from './indexed-graph';

const n = (id: string, type: string, file?: string, extra: object = {}): GraphNode => ({
  id,
  type,
  data: { ...(file === undefined ? {} : { file }), ...extra },
});
const arc = (
  source: string,
  type: string | undefined,
  target: string,
  data?: object,
): GraphEdge => ({
  source,
  target,
  ...(type === undefined ? {} : { type }),
  ...(data === undefined ? {} : { data: { ...data } }),
});
const ids = (p: GraphPayload): string[] => p.nodes.map((node) => node.id);
const lines = (edges: readonly GraphEdge[]): string[] =>
  edges.map(
    (edge) => `${edge.source} ${edge.type ?? '-'} ${edge.target} ${JSON.stringify(edge.data)}`,
  );
const order = (a: string, b: string): number => Number(a > b) - Number(a < b);
const sorted = (xs: readonly string[]): string[] => xs.toSorted(order);

const MOD = n('file:a.py:MODULE:$root', 'MODULE', 'a.py');
const METH = n('file:a.py:METHOD:f', 'METHOD', 'a.py');
const B_CALL = n('file:b.py:CALL:$root:0', 'CALL', 'b.py');
const SYM_F = n('`a.py`/f().', 'SYMBOL', 'a.py');
const TAG = n('t1', 'TAG', 'a.py');
const FILE_A = n('file:a.py', 'FILE', 'a.py', { path: 'a.py' });
const ODD = n('file:a.py:WIDGET:w', 'WIDGET', 'a.py');
const DIR = n('dir:pkg', 'DIRECTORY', 'a.py');
const DECL = arc(MOD.id, 'DECLARES', METH.id);
const DEF = arc(METH.id, 'DEFINES', SYM_F.id);
const CALLS = arc(B_CALL.id, 'CALLS', SYM_F.id, { status: 'resolved' });
const SRC = arc(MOD.id, 'SOURCE_FILE', FILE_A.id);
const SEED: GraphPayload = {
  seq: 4,
  nodes: [MOD, METH, B_CALL, SYM_F, TAG, FILE_A, ODD, DIR],
  edges: [DECL, DEF, CALLS, SRC],
};

describe('createIndexedGraph', () => {
  it('reads back the payload it was given, in order, and an empty graph at seq -1', () => {
    const graph = createIndexedGraph(SEED);
    expect(graph.payload()).toStrictEqual(SEED);
    expect([graph.seq, graph.nodeCount, graph.edgeCount]).toEqual([4, 8, 4]);
    expect(createIndexedGraph().payload()).toStrictEqual({ seq: -1, nodes: [], edges: [] });
  });

  it('changes nothing of its input and shares no array with it', () => {
    const input = structuredClone(SEED);
    const graph = createIndexedGraph(input);
    graph.setNode(n('x', 'TAG'));
    graph.addEdge(arc('x', 'TAGGED_BY', 'x'));
    graph.removeIds([MOD.id]);
    expect(input).toStrictEqual(SEED);
    const out = graph.payload();
    expect([out.nodes === input.nodes, out.edges === input.edges]).toEqual([false, false]);
  });

  // After the implementation (S64-1 reversed): every copy of a repeated id is held in its place.
  it('holds every copy of a repeated node id in its place; node() is the last copy', () => {
    const later = n(MOD.id, 'MODULE', 'a.py', { name: 'second' });
    const graph = createIndexedGraph({ seq: 0, nodes: [MOD, TAG, later], edges: [] });
    expect(graph.payload().nodes).toStrictEqual([MOD, TAG, later]);
    expect([graph.nodeCount, graph.node(MOD.id), graph.copies(MOD.id)]).toEqual([
      3,
      later,
      [MOD, later],
    ]);
  });
});

describe('IndexedGraph nodes', () => {
  it('sets a held id in its place and a new id at the end', () => {
    const graph = createIndexedGraph(SEED);
    const renamed = { ...METH, name: 'g' };
    graph.setNode(renamed);
    graph.setNode(n('new', 'TAG'));
    expect(ids(graph.payload())).toEqual([...SEED.nodes.map((x) => x.id), 'new']);
    expect(graph.node(METH.id)).toBe(renamed);
    expect(graph.node('absent')).toBeUndefined();
    expect(graph.nodeCount).toBe(9);
  });

  it('puts a removed id that is set again at the end', () => {
    const graph = createIndexedGraph(SEED);
    graph.removeIds([MOD.id]);
    graph.setNode(MOD);
    expect(ids(graph.payload())).toEqual([
      METH.id,
      B_CALL.id,
      SYM_F.id,
      TAG.id,
      FILE_A.id,
      ODD.id,
      DIR.id,
      MOD.id,
    ]);
  });
});

describe('IndexedGraph.fileOwnedIds', () => {
  it("holds a file's file-owned and unknown-label nodes, and never FILE, SYMBOL, TAG or DIRECTORY", () => {
    const graph = createIndexedGraph(SEED);
    expect(sorted(graph.fileOwnedIds('a.py'))).toEqual(sorted([MOD.id, METH.id, ODD.id]));
    expect(graph.fileOwnedIds('b.py')).toEqual([B_CALL.id]);
    expect(graph.fileOwnedIds('c.py')).toEqual([]);
  });

  it('follows every change: a set that moves a node to another file, a new node, a removal', () => {
    const graph = createIndexedGraph(SEED);
    graph.setNode({ ...METH, data: { file: 'b.py' } });
    graph.setNode(n('file:a.py:CALL:$root:0', 'CALL', 'a.py'));
    graph.setNode({ ...ODD, data: {} });
    graph.removeIds([MOD.id]);
    expect(graph.fileOwnedIds('a.py')).toEqual(['file:a.py:CALL:$root:0']);
    expect(sorted(graph.fileOwnedIds('b.py'))).toEqual(sorted([B_CALL.id, METH.id]));
  });

  it("reads only a string file: a number or an absent data is no file's", () => {
    const graph = createIndexedGraph({
      seq: 0,
      nodes: [
        { id: 'm1', type: 'METHOD', data: { file: 7 } },
        { id: 'm2', type: 'METHOD' },
      ],
      edges: [],
    });
    expect([graph.fileOwnedIds('7'), graph.fileOwnedIds('undefined')]).toEqual([[], []]);
  });

  it('returns a fresh array each time', () => {
    const graph = createIndexedGraph(SEED);
    const first = graph.fileOwnedIds('b.py');
    first.push('junk');
    expect(graph.fileOwnedIds('b.py')).toEqual([B_CALL.id]);
  });
});

describe('IndexedGraph edges', () => {
  it('adds at the end and replaces in place; outEdges reads one source in edge order', () => {
    const graph = createIndexedGraph(SEED);
    const second = arc(MOD.id, 'DECLARES', METH.id, { k: 2 });
    graph.addEdge(second);
    const [first] = graph.outEdges(MOD.id);
    if (first === undefined) throw new Error('test bug: no edge');
    graph.replaceEdge(first, arc(MOD.id, 'DECLARES', METH.id, { k: 1 }));
    expect(lines(graph.payload().edges)).toEqual(
      lines([arc(MOD.id, 'DECLARES', METH.id, { k: 1 }), DEF, CALLS, SRC, second]),
    );
    expect(lines(graph.outEdges(MOD.id).map((slot) => slot.edge))).toEqual(
      lines([arc(MOD.id, 'DECLARES', METH.id, { k: 1 }), SRC, second]),
    );
    expect([graph.outEdges('absent'), graph.edgeCount]).toEqual([[], 5]);
  });

  it('counts the edges into an id, a self-loop and an edge from no node included', () => {
    const graph = createIndexedGraph(SEED);
    graph.addEdge(arc(SYM_F.id, 'ALIAS_OF', SYM_F.id));
    graph.addEdge(arc('ghost', undefined, SYM_F.id));
    expect([graph.inDegree(SYM_F.id), graph.inDegree(MOD.id), graph.inDegree('ghost')]).toEqual([
      4, 0, 0,
    ]);
  });
});

describe('IndexedGraph.removeIds', () => {
  it("removes the nodes and every edge they end, and returns each removed edge's two ends", () => {
    const graph = createIndexedGraph(SEED);
    const ends = graph.removeIds([METH.id, MOD.id]);
    expect(ends.toSorted(order)).toEqual(
      [MOD.id, METH.id, METH.id, SYM_F.id, MOD.id, FILE_A.id].toSorted(order),
    );
    expect(ids(graph.payload())).toEqual([B_CALL.id, SYM_F.id, TAG.id, FILE_A.id, ODD.id, DIR.id]);
    expect(lines(graph.payload().edges)).toEqual(lines([CALLS]));
    expect([graph.inDegree(SYM_F.id), graph.inDegree(FILE_A.id), graph.outEdges(MOD.id)]).toEqual([
      1,
      0,
      [],
    ]);
  });

  it('removes the edges of an id no node holds, a self-loop once, and ignores a repeated id', () => {
    const graph = createIndexedGraph({
      seq: 0,
      nodes: [SYM_F, TAG],
      edges: [
        arc('ghost', 'CALLS', SYM_F.id),
        arc(TAG.id, 'X', TAG.id),
        arc(SYM_F.id, 'T', TAG.id),
      ],
    });
    const ends = graph.removeIds(['ghost', TAG.id, TAG.id]);
    expect(ends.toSorted(order)).toEqual(
      ['ghost', SYM_F.id, TAG.id, TAG.id, SYM_F.id, TAG.id].toSorted(order),
    );
    expect(graph.payload()).toStrictEqual({ seq: 0, nodes: [SYM_F], edges: [] });
    expect([graph.nodeCount, graph.edgeCount, graph.inDegree(SYM_F.id)]).toEqual([1, 0, 0]);
  });

  it('keeps every other node and edge in its place, and the seq', () => {
    const graph = createIndexedGraph(SEED);
    graph.removeIds([B_CALL.id, 'no-such-id']);
    graph.seq = 9;
    expect(graph.payload()).toStrictEqual({
      seq: 9,
      nodes: [MOD, METH, SYM_F, TAG, FILE_A, ODD, DIR],
      edges: [DECL, DEF, SRC],
    });
  });
});

// Round two (BMO-153 test review): the gaps it named in the suite above.
/** Ids an iterator yields once: removeIds reads its argument a single time. */
function* onePass(...xs: string[]): Generator<string> {
  yield* xs;
}

describe('IndexedGraph, round two', () => {
  const P = n('p', 'SYMBOL');
  const Q = ['q1', 'q2', 'q3', 'q4'].map((id) => n(id, 'SYMBOL'));
  const FAN = Q.map((q) => arc(P.id, 'ALIAS_OF', q.id));

  it("returns a held slot from addEdge, and replaceEdge changes the slot's edge in place", () => {
    const graph = createIndexedGraph(SEED);
    const extra = arc(SYM_F.id, 'ALIAS_OF', SYM_F.id, { k: 1 });
    const slot = graph.addEdge(extra);
    expect(slot.edge).toBe(extra);
    const next = arc(SYM_F.id, 'ALIAS_OF', SYM_F.id, { k: 2 });
    graph.replaceEdge(slot, next);
    expect([slot.edge, graph.outEdges(SYM_F.id)[0]?.edge, graph.payload().edges[4]]).toEqual([
      next,
      next,
      next,
    ]);
    const [first] = graph.outEdges(MOD.id);
    if (first === undefined) throw new Error('test bug: no edge');
    const changed = arc(MOD.id, 'DECLARES', METH.id, { k: 3 });
    graph.replaceEdge(first, changed);
    expect([first.edge, graph.outEdges(MOD.id)[0]?.edge]).toEqual([changed, changed]);
  });

  it('hands out arrays a caller may change without changing the graph', () => {
    const graph = createIndexedGraph(SEED);
    const out = graph.payload();
    Reflect.set(out.nodes, 'length', 0);
    Reflect.set(out.edges, 'length', 0);
    graph.outEdges(MOD.id).length = 0;
    expect(graph.payload()).toStrictEqual(SEED);
    expect(graph.outEdges(MOD.id).map((slot) => slot.edge)).toEqual([DECL, SRC]);
  });

  it("keeps a survivor's other outgoing edges in order, and counts nothing into a removed id", () => {
    const graph = createIndexedGraph({ seq: 0, nodes: [P, ...Q], edges: FAN });
    graph.removeIds(onePass('q2', 'nobody'));
    expect(graph.outEdges(P.id).map((slot) => slot.edge.target)).toEqual(['q1', 'q3', 'q4']);
    expect([graph.inDegree('q2'), graph.inDegree('q3')]).toEqual([0, 1]);
    expect(ids(graph.payload())).toEqual(['p', 'q1', 'q3', 'q4']);
    graph.removeIds(['q1']);
    expect(graph.outEdges(P.id).map((slot) => slot.edge.target)).toEqual(['q3', 'q4']);
  });

  it('counts and removes the edges into an id no node holds', () => {
    const graph = createIndexedGraph({ seq: 0, nodes: [P], edges: [arc(P.id, 'CALLS', 'ghost')] });
    expect(graph.inDegree('ghost')).toBe(1);
    expect(graph.removeIds(['ghost'])).toEqual([P.id, 'ghost']);
    expect([graph.inDegree('ghost'), graph.outEdges(P.id), graph.edgeCount]).toEqual([0, [], 0]);
  });

  // After the implementation (S64-1 reversed): each copy is indexed by its own owner.
  it('indexes each copy of a repeated id, and re-indexes a set whose label changes', () => {
    const asSymbol = n(MOD.id, 'SYMBOL', 'a.py');
    const graph = createIndexedGraph({ seq: 0, nodes: [MOD, TAG, asSymbol], edges: [] });
    expect([graph.nodeCount, graph.fileOwnedIds('a.py')]).toEqual([3, [MOD.id]]);
    graph.setNode(MOD);
    expect([graph.payload().nodes, graph.fileOwnedIds('a.py')]).toEqual([[MOD, TAG], [MOD.id]]);
    graph.setNode({ ...MOD, type: 'TAG' });
    expect([graph.fileOwnedIds('a.py'), graph.nodeCount]).toEqual([[], 2]);
    graph.setNode({ ...MOD, type: 'WIDGET' });
    expect(graph.fileOwnedIds('a.py')).toEqual([MOD.id]);
  });
});

// After the implementation (S64-1 reversed): the copy-level methods a repeated id needs. Expected
// values come from their doc comments and master's writes (test/oracle/file-writes.ts): a
// replace-file deletes the file's copies, then keeps each id's last surviving copy in its first
// surviving copy's place; a delete-file deletes the file's copies and keeps the rest as they are.
describe('IndexedGraph with a repeated id', () => {
  const XA = n('x', 'METHOD', 'a.py');
  const XB = n('x', 'METHOD', 'b.py');
  const XC = n('x', 'METHOD', 'c.py', { k: 3 });
  const YA = n('y', 'METHOD', 'a.py');
  const T = n('t', 'TAG');

  it("removeFileOwned takes the file's copies alone, every edge of their ids, and counts copies", () => {
    const graph = createIndexedGraph({
      seq: 0,
      nodes: [XA, T, XB, YA],
      edges: [arc('x', 'X', 't'), arc('y', 'Y', 't'), arc('t', 'Z', 'x')],
    });
    const { removed, ends } = graph.removeFileOwned('a.py');
    expect([removed, ends.toSorted(order)]).toEqual([2, ['t', 't', 't', 'x', 'x', 'y']]);
    expect(graph.payload()).toStrictEqual({ seq: 0, nodes: [T, XB], edges: [] });
    expect([graph.copies('x'), graph.fileOwnedIds('b.py'), graph.fileOwnedIds('a.py')]).toEqual([
      [XB],
      ['x'],
      [],
    ]);
    expect(graph.removeFileOwned('zz.py')).toEqual({ removed: 0, ends: [] });
  });

  it('removes a first, a middle and a last copy and keeps the others in order', () => {
    const graph = createIndexedGraph({ seq: 0, nodes: [XB, XA, T, XC], edges: [] });
    graph.removeFileOwned('a.py');
    expect([graph.copies('x'), graph.node('x')]).toEqual([[XB, XC], XC]);
    graph.removeFileOwned('b.py');
    expect([graph.copies('x'), graph.payload().nodes]).toEqual([[XC], [T, XC]]);
    graph.removeFileOwned('c.py');
    expect([graph.copies('x'), graph.node('x'), graph.nodeCount]).toEqual([[], undefined, 1]);
  });

  // After sabotage (#8, #9, #14): the first of three copies goes, then a later one, and a file that
  // owns two copies of one id.
  it('promotes the second of three copies when the first goes, and drops a later copy alone', () => {
    const XD = n('x', 'METHOD', 'd.py');
    const graph = createIndexedGraph({ seq: 0, nodes: [XA, XB, T, XC, XD], edges: [] });
    graph.removeFileOwned('a.py');
    expect([graph.copies('x'), graph.node('x')]).toEqual([[XB, XC, XD], XD]);
    graph.removeFileOwned('d.py');
    expect([graph.copies('x'), graph.node('x')]).toEqual([[XB, XC], XC]);
    expect(graph.payload().nodes).toStrictEqual([XB, T, XC]);
  });

  it('lists an id once when the file owns two of its copies, and removes both', () => {
    const XA2 = n('x', 'METHOD', 'a.py', { k: 2 });
    const graph = createIndexedGraph({ seq: 0, nodes: [XA, T, XA2], edges: [] });
    expect(graph.fileOwnedIds('a.py')).toEqual(['x']);
    expect(graph.removeFileOwned('a.py')).toEqual({ removed: 2, ends: [] });
  });

  it("collapseRepeated keeps each repeated id's last copy in its first copy's place", () => {
    const graph = createIndexedGraph({ seq: 0, nodes: [XA, T, XB, YA, XC], edges: [] });
    graph.collapseRepeated();
    expect(graph.payload().nodes).toStrictEqual([XC, T, YA]);
    expect([graph.fileOwnedIds('a.py'), graph.fileOwnedIds('c.py'), graph.nodeCount]).toEqual([
      ['y'],
      ['x'],
      3,
    ]);
    graph.collapseRepeated();
    expect(graph.payload().nodes).toStrictEqual([XC, T, YA]);
  });

  it("removeIds takes every copy, and setNode keeps only the first copy's place", () => {
    const graph = createIndexedGraph({ seq: 0, nodes: [XA, T, XB], edges: [] });
    graph.setNode(XC);
    expect([graph.payload().nodes, graph.fileOwnedIds('a.py'), graph.fileOwnedIds('b.py')]).toEqual(
      [[XC, T], [], []],
    );
    const again = createIndexedGraph({ seq: 0, nodes: [XA, T, XB], edges: [arc('t', 'Z', 'x')] });
    expect(again.removeIds(['x'])).toEqual(['t', 'x']);
    expect([again.payload().nodes, again.copies('x'), again.fileOwnedIds('b.py')]).toEqual([
      [T],
      [],
      [],
    ]);
  });
});

// ── BMO-153 part 2 (controller decision 169) ──
// The slot-level methods and the path and file indexes that merge-filesystem, the delta apply and
// the reads use. Expected values come from their doc comments: `rank` orders held slots as
// `payload()` orders their nodes and edges; an entry key is `data.path` when a string, else the id.

const idsOf = (slots: readonly NodeSlot[]): string[] => sorted(slots.map((slot) => slot.node.id));
const nodesOf = (slots: readonly NodeSlot[]): GraphNode[] => slots.map((slot) => slot.node);
const byRank = (a: { readonly rank: number }, b: { readonly rank: number }): number =>
  a.rank - b.rank;

describe('IndexedGraph, part 2: slots, ranks, replaceSlot and removeSlots', () => {
  const XA = n('x', 'METHOD', 'a.py');
  const XB = n('x', 'METHOD', 'b.py', { k: 2 });
  const XC = n('x', 'METHOD', 'c.py', { k: 3 });
  const T = n('t', 'TAG');
  const YA = n('y', 'METHOD', 'a.py');
  const YC = n('y', 'METHOD', 'c.py');

  it('slots(id) lists every copy in node order, and ranks order the slots as payload() does', () => {
    const graph = createIndexedGraph({ seq: 0, nodes: [XA, T, XB, YA], edges: [] });
    expect([nodesOf(graph.slots('x')), graph.slots('zz')]).toEqual([[XA, XB], []]);
    graph.slots('x').pop();
    expect(graph.slots('x')).toHaveLength(2);
    graph.removeIds(['t']);
    graph.setNode(T);
    graph.setNode(YC);
    const held = ['y', 't', 'x'].flatMap((id) => graph.slots(id));
    expect(nodesOf(held.toSorted(byRank))).toStrictEqual(graph.payload().nodes);
    expect(graph.payload().nodes).toStrictEqual([XA, XB, YC, T]);
  });

  it('replaceSlot changes one copy in its place, keeps the others, and the indexes follow it', () => {
    const graph = createIndexedGraph({ seq: 0, nodes: [XA, T, XB], edges: [] });
    const [, lastX] = graph.slots('x');
    const [tSlot] = graph.slots('t');
    if (lastX === undefined || tSlot === undefined) throw new Error('test bug: slots');
    graph.replaceSlot(lastX, XC);
    expect(graph.payload().nodes).toStrictEqual([XA, T, XC]);
    expect([graph.node('x'), graph.slots('x')[1]?.rank, graph.copies('x')]).toEqual([
      XC,
      lastX.rank,
      [XA, XC],
    ]);
    expect([
      graph.fileOwnedIds('b.py'),
      graph.fileOwnedIds('c.py'),
      graph.fileOwnedIds('a.py'),
    ]).toEqual([[], ['x'], ['x']]);
    expect([nodesOf(graph.fileSlots('c.py')), graph.fileSlots('b.py')]).toEqual([[XC], []]);
    // A slot the graph no longer holds: nothing changes.
    graph.removeIds(['t']);
    graph.replaceSlot(tSlot, n('t', 'TAG', 'z.py'));
    expect([graph.payload().nodes, graph.fileSlots('z.py'), graph.copies('t')]).toEqual([
      [XA, XC],
      [],
      [],
    ]);
  });

  it('removeSlots takes the given copies alone and every edge of their ids, and ignores a slot not held', () => {
    const TX = arc('t', 'Z', 'x');
    const YT = arc('y', 'Y', 't');
    const XY = arc('x', 'X', 'y');
    const graph = createIndexedGraph({ seq: 0, nodes: [XA, T, XB, YA], edges: [TX, YT, XY] });
    const [firstX] = graph.slots('x');
    if (firstX === undefined) throw new Error('test bug: slots');
    graph.removeSlots([firstX]);
    expect(graph.payload()).toStrictEqual({ seq: 0, nodes: [T, XB, YA], edges: [YT] });
    expect([
      graph.copies('x'),
      graph.fileOwnedIds('a.py'),
      nodesOf(graph.fileSlots('a.py')),
    ]).toEqual([[XB], ['y'], [YA]]);
    graph.removeSlots([firstX]);
    expect(graph.nodeCount).toBe(3);
    graph.removeSlots(new Set([...graph.slots('t'), ...graph.slots('y')]));
    expect(graph.payload()).toStrictEqual({ seq: 0, nodes: [XB], edges: [] });
    expect([graph.inDegree('t'), graph.outDegree('y'), graph.edgeCount]).toEqual([0, 0, 0]);
  });

  it('inEdges reads one target in edge order; outDegree counts one source; both follow changes', () => {
    const e1 = arc('a', 'P', 'b');
    const e2 = arc('c', 'Q', 'b');
    const e3 = arc('b', 'R', 'b');
    const e4 = arc('a', 'S', 'c');
    const graph = createIndexedGraph({
      seq: 0,
      nodes: [n('a', 'TAG'), n('b', 'TAG')],
      edges: [e1, e2, e3, e4],
    });
    expect(graph.inEdges('b').map((slot) => slot.edge)).toEqual([e1, e2, e3]);
    expect(['a', 'b', 'c', 'z'].map((id) => graph.outDegree(id))).toEqual([2, 1, 1, 0]);
    const [first] = graph.inEdges('b');
    if (first === undefined) throw new Error('test bug: inEdges');
    const e1b = arc('a', 'P', 'b', { w: 1 });
    const e5 = arc('z', 'T', 'b');
    graph.replaceEdge(first, e1b);
    graph.addEdge(e5);
    const into = graph.inEdges('b');
    expect(into.map((slot) => slot.edge)).toEqual([e1b, e2, e3, e5]);
    expect(into.map((slot) => slot.edge)).toEqual(into.toSorted(byRank).map((slot) => slot.edge));
    graph.removeIds(['c']);
    expect([graph.inEdges('b').map((slot) => slot.edge), graph.outDegree('a')]).toEqual([
      [e1b, e3, e5],
      1,
    ]);
    graph.inEdges('b').pop();
    expect(graph.inEdges('b')).toHaveLength(3);
  });

  it('eachNode yields the held nodes in order, without handing out an array', () => {
    const graph = createIndexedGraph(SEED);
    const iterator = graph.eachNode();
    expect(Array.isArray(iterator)).toBe(false);
    expect([...iterator]).toStrictEqual(SEED.nodes);
    graph.removeIds([METH.id]);
    graph.setNode(METH);
    graph.setNode({ ...MOD, name: 'm' });
    expect([...graph.eachNode()]).toStrictEqual(graph.payload().nodes);
    expect([...graph.eachNode()].at(-1)).toBe(METH);
  });
});

const entry = (id: string, type: string, path?: unknown): GraphNode => ({
  id,
  type,
  data: path === undefined ? {} : { path },
});
const ID = (node: GraphNode): string => node.id;

describe('IndexedGraph, part 2: DIRECTORY and FILE entries by path', () => {
  const ROOT = entry('dir:.', 'DIRECTORY', '.');
  const APP = entry('dir:app', 'DIRECTORY', 'app');
  const APP_X = entry('file:app/x.py', 'FILE', 'app/x.py');
  const SUB = entry('dir:app/sub', 'DIRECTORY', 'app/sub');
  const DEEP = entry('file:app/sub/y.py', 'FILE', 'app/sub/y.py');
  // No DIRECTORY app/gap is held: a file is under every prefix of its path all the same.
  const GAP = entry('file:app/gap/q.py', 'FILE', 'app/gap/q.py');
  const WIDE = entry('file:application/z.py', 'FILE', 'application/z.py');
  // No string path: keyed by the id.
  const BY_ID = entry('app/w.py', 'FILE');
  const NUM = entry('dir:n', 'DIRECTORY', 5);
  const TWICE = entry('file:a//b', 'FILE', 'a//b');
  const MOD_ENTRY = entry('app/m.py', 'MODULE', 'app/m.py');
  const ENTRIES = [ROOT, APP, APP_X, SUB, DEEP, GAP, WIDE, BY_ID, NUM, TWICE];
  it('finds an entry by its data.path, else by its id, and never a node of another label', () => {
    const graph = createIndexedGraph({ seq: 0, nodes: [...ENTRIES, MOD_ENTRY], edges: [] });
    const found = ['app', 'app/w.py', 'dir:n', 'app/m.py', '5', 'nope', 'dir:app'].map((path) =>
      nodesOf(graph.entries(path)),
    );
    expect(found).toEqual([[APP], [BY_ID], [NUM], [], [], [], []]);
    expect(idsOf(graph.allEntries())).toEqual(sorted(ENTRIES.map(ID)));
    expect([APP, BY_ID, NUM, MOD_ENTRY, TAG].map((node) => entryKey(node))).toEqual([
      'app',
      'app/w.py',
      'dir:n',
      undefined,
      undefined,
    ]);
  });

  it('finds what is under a path on a segment boundary, at any depth', () => {
    const graph = createIndexedGraph({ seq: 0, nodes: [...ENTRIES, MOD_ENTRY], edges: [] });
    const under = (path: string): string[] => idsOf(graph.entriesUnder(path));
    expect(under('app')).toEqual(sorted([APP_X, SUB, DEEP, GAP, BY_ID].map(ID)));
    expect([under('app/sub'), under('app/gap'), under('app/x.py'), under('.')]).toEqual([
      [DEEP.id],
      [GAP.id],
      [],
      [],
    ]);
    expect([under('application'), under('appl'), under('a'), under('a/'), under('')]).toEqual([
      [WIDE.id],
      [],
      [TWICE.id],
      [TWICE.id],
      [],
    ]);
  });

  it('lists the entries of one key in node order, a DIRECTORY and a FILE sharing it included', () => {
    const FILE_PKG = entry('file:pkg', 'FILE', 'pkg');
    const DIR_PKG = entry('dir:pkg', 'DIRECTORY', 'pkg');
    const AGAIN = { ...FILE_PKG, name: 'again' };
    const graph = createIndexedGraph({
      seq: 0,
      nodes: [FILE_PKG, ROOT, DIR_PKG, AGAIN],
      edges: [],
    });
    expect(nodesOf(graph.entries('pkg'))).toEqual([FILE_PKG, DIR_PKG, AGAIN]);
  });

  it('follows a set that moves a path or a label, a replaced slot, the removals and a collapse', () => {
    const graph = createIndexedGraph({ seq: 0, nodes: [...ENTRIES, MOD_ENTRY], edges: [] });
    graph.setNode(entry(SUB.id, 'DIRECTORY', 'lib/sub'));
    expect([idsOf(graph.entries('lib/sub')), idsOf(graph.entriesUnder('lib'))]).toEqual([
      [SUB.id],
      [SUB.id],
    ]);
    expect(idsOf(graph.entriesUnder('app'))).toEqual(sorted([APP_X, DEEP, GAP, BY_ID].map(ID)));
    graph.setNode(entry(MOD_ENTRY.id, 'FILE', 'app/m.py'));
    const [x] = graph.slots(APP_X.id);
    if (x === undefined) throw new Error('test bug: slots');
    graph.replaceSlot(x, entry(APP_X.id, 'MODULE', 'app/x.py'));
    expect([graph.entries('app/x.py'), idsOf(graph.entries('app/m.py'))]).toEqual([
      [],
      [MOD_ENTRY.id],
    ]);
    graph.removeIds([GAP.id]);
    graph.removeSlots(graph.entries('app/w.py'));
    expect(idsOf(graph.entriesUnder('app'))).toEqual(sorted([DEEP.id, MOD_ENTRY.id]));
    expect(graph.allEntries()).toHaveLength(ENTRIES.length - 2);

    const P = entry('d', 'DIRECTORY', 'p');
    const Q = entry('d', 'DIRECTORY', 'q/r');
    const repeated = createIndexedGraph({ seq: 0, nodes: [P, ROOT, Q], edges: [] });
    expect([nodesOf(repeated.entries('p')), nodesOf(repeated.entriesUnder('q'))]).toEqual([
      [P],
      [Q],
    ]);
    repeated.collapseRepeated();
    expect([
      repeated.entries('p'),
      nodesOf(repeated.entries('q/r')),
      nodesOf(repeated.entriesUnder('q')),
    ]).toEqual([[], [Q], [Q]]);
    expect(repeated.allEntries()).toHaveLength(2);
  });
});

describe('IndexedGraph, part 2: fileSlots', () => {
  it('holds every copy whose file is that string, of any label: more than the file-owned subgraph', () => {
    const graph = createIndexedGraph(SEED);
    expect(idsOf(graph.fileSlots('a.py'))).toEqual(
      sorted([MOD, METH, SYM_F, TAG, FILE_A, ODD, DIR].map((node) => node.id)),
    );
    expect([nodesOf(graph.fileSlots('b.py')), graph.fileSlots('zz.py')]).toEqual([[B_CALL], []]);
    expect(sorted(graph.fileOwnedIds('a.py'))).toEqual(sorted([MOD.id, METH.id, ODD.id]));
    const odd = createIndexedGraph({
      seq: 0,
      nodes: [n('q', 'METHOD', undefined, { file: 3 })],
      edges: [],
    });
    expect(odd.fileSlots('3')).toEqual([]);
  });

  it('removeFileOwned still takes only the file-owned and unknown-label copies of the file', () => {
    const graph = createIndexedGraph(SEED);
    expect(graph.removeFileOwned('a.py').removed).toBe(3);
    expect(idsOf(graph.fileSlots('a.py'))).toEqual(
      sorted([SYM_F, TAG, FILE_A, DIR].map((x) => x.id)),
    );
    expect(graph.payload().nodes).toStrictEqual([B_CALL, SYM_F, TAG, FILE_A, DIR]);
  });

  it('follows a set that moves a node to another file or drops its file, and a removal', () => {
    const graph = createIndexedGraph(SEED);
    graph.setNode(n(TAG.id, 'TAG', 'b.py'));
    graph.setNode({ id: SYM_F.id, type: 'SYMBOL' });
    graph.removeIds([METH.id]);
    expect(idsOf(graph.fileSlots('a.py'))).toEqual(
      sorted([MOD, FILE_A, ODD, DIR].map((x) => x.id)),
    );
    expect(idsOf(graph.fileSlots('b.py'))).toEqual(sorted([B_CALL.id, TAG.id]));
  });
});

// Round two (review 6-11): ranks that a constant would fake, repeated ids through eachNode and the
// file index, entries kept in node order through changes, replaceSlot onto and off the entries, and
// removeSlots over duplicates, a slot no longer held and a one-pass iterable.
describe('IndexedGraph, part 2, round two', () => {
  const XA = n('x', 'METHOD', 'a.py');
  const XB = n('x', 'METHOD', 'b.py', { k: 2 });
  const XC = n('x', 'METHOD', 'c.py', { k: 3 });
  const T = n('t', 'TAG');

  it('ranks order edge slots as payload().edges does, through replaceEdge, addEdge and removals', () => {
    const e2b = arc('c', 'Q', 'b', { w: 2 });
    const e5 = arc('z', 'T', 'b');
    const graph = createIndexedGraph({
      seq: 0,
      nodes: [],
      edges: [arc('a', 'P', 'b'), arc('c', 'Q', 'b'), arc('b', 'R', 'c'), arc('a', 'S', 'c')],
    });
    const [, second] = graph.inEdges('b');
    if (second === undefined) throw new Error('test bug: inEdges');
    graph.replaceEdge(second, e2b);
    graph.addEdge(e5);
    graph.removeIds(['a']);
    const held = [...graph.inEdges('b'), ...graph.inEdges('c')];
    expect(
      held
        .toReversed()
        .toSorted(byRank)
        .map((slot) => slot.edge),
    ).toStrictEqual(graph.payload().edges);
    expect(graph.payload().edges).toStrictEqual([e2b, arc('b', 'R', 'c'), e5]);
    expect(new Set(held.map((slot) => slot.rank)).size).toBe(3);
    expect([graph.inEdges('absent'), graph.outDegree('z'), graph.outDegree('a')]).toEqual([
      [],
      1,
      0,
    ]);
  });

  it('eachNode yields every copy of a repeated id in its place', () => {
    const graph = createIndexedGraph({ seq: 0, nodes: [XA, T, XB], edges: [] });
    expect([...graph.eachNode()]).toStrictEqual([XA, T, XB]);
  });

  it('keeps the entries of one key in node order when a copy is replaced or another moves onto it', () => {
    const FILE_PKG = entry('file:pkg', 'FILE', 'pkg');
    const ROOT = entry('dir:.', 'DIRECTORY', '.');
    const DIR_PKG = entry('dir:pkg', 'DIRECTORY', 'pkg');
    const AGAIN = { ...FILE_PKG, name: 'again' };
    const graph = createIndexedGraph({
      seq: 0,
      nodes: [FILE_PKG, ROOT, DIR_PKG, AGAIN],
      edges: [],
    });
    const [first] = graph.slots(FILE_PKG.id);
    if (first === undefined) throw new Error('test bug: slots');
    const MOVED = { ...FILE_PKG, name: 'moved' };
    graph.replaceSlot(first, MOVED);
    expect(nodesOf(graph.entries('pkg'))).toEqual([MOVED, DIR_PKG, AGAIN]);
    const ROOT_ON_PKG = entry(ROOT.id, 'DIRECTORY', 'pkg');
    graph.setNode(ROOT_ON_PKG);
    expect([nodesOf(graph.entries('pkg')), graph.entries('.')]).toEqual([
      [MOVED, ROOT_ON_PKG, DIR_PKG, AGAIN],
      [],
    ]);
  });

  it('replaceSlot moves an entry, turns a node into an entry and back, and touches one copy', () => {
    const X_FILE = entry('file:app/x.py', 'FILE', 'app/x.py');
    const M = entry('app/m.py', 'MODULE', 'app/m.py');
    const graph = createIndexedGraph({ seq: 0, nodes: [X_FILE, M, XA, XB], edges: [] });
    const [xFile] = graph.slots(X_FILE.id);
    const [m] = graph.slots(M.id);
    const [firstX, lastX] = graph.slots('x');
    if (xFile === undefined || m === undefined || firstX === undefined || lastX === undefined) {
      throw new Error('test bug: slots');
    }
    const MOVED = entry(X_FILE.id, 'FILE', 'lib/x.py');
    graph.replaceSlot(xFile, MOVED);
    const M_FILE = entry(M.id, 'FILE', 'app/m.py');
    graph.replaceSlot(m, M_FILE);
    expect([
      graph.entries('app/x.py'),
      nodesOf(graph.entries('lib/x.py')),
      nodesOf(graph.entriesUnder('lib')),
      nodesOf(graph.entriesUnder('app')),
      idsOf(graph.allEntries()),
    ]).toEqual([[], [MOVED], [MOVED], [M_FILE], sorted([X_FILE.id, M.id])]);
    graph.replaceSlot(m, M);
    expect([graph.entries('app/m.py'), nodesOf(graph.allEntries())]).toEqual([[], [MOVED]]);
    graph.replaceSlot(firstX, XC);
    expect([graph.node('x'), graph.copies('x')]).toEqual([XB, [XC, XB]]);
    const TAG_B = n('x', 'TAG', 'b.py');
    graph.replaceSlot(lastX, TAG_B);
    expect([
      graph.fileOwnedIds('b.py'),
      nodesOf(graph.fileSlots('b.py')),
      graph.fileOwnedIds('c.py'),
    ]).toEqual([[], [TAG_B], ['x']]);
  });

  it('removeSlots takes a duplicated slot once, ignores one no longer held, and reads a one-pass iterable', () => {
    const graph = createIndexedGraph({ seq: 0, nodes: [XA, XB, XC, T], edges: [] });
    const [, second, third] = graph.slots('x');
    if (second === undefined || third === undefined) throw new Error('test bug: slots');
    graph.removeSlots([second, second]);
    expect([graph.copies('x'), graph.nodeCount]).toEqual([[XA, XC], 3]);
    const TX = arc('t', 'Z', 'x');
    graph.addEdge(TX);
    graph.removeSlots([second]);
    expect([graph.copies('x'), graph.payload().edges]).toEqual([[XA, XC], [TX]]);
    graph.removeSlots(oneSlotPass(third));
    expect(graph.payload()).toStrictEqual({ seq: 0, nodes: [XA, T], edges: [] });
  });

  it('fileSlots drops the copies a collapse or a set of a repeated id removes', () => {
    const collapsed = createIndexedGraph({ seq: 0, nodes: [XA, T, XB], edges: [] });
    collapsed.collapseRepeated();
    expect([collapsed.fileSlots('a.py'), nodesOf(collapsed.fileSlots('b.py'))]).toEqual([[], [XB]]);
    const set = createIndexedGraph({ seq: 0, nodes: [XA, T, XB], edges: [] });
    set.setNode(XC);
    expect([set.fileSlots('a.py'), set.fileSlots('b.py'), nodesOf(set.fileSlots('c.py'))]).toEqual([
      [],
      [],
      [XC],
    ]);
  });
});

/** `slot` once, through an iterable that can be read only once. */
function* oneSlotPass(slot: NodeSlot): Generator<NodeSlot> {
  yield slot;
}
