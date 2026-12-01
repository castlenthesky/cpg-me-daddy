// The indexed graph MemoryStore holds (controller decision 167, BMO-153). Expected values come from
// IndexedGraph's and createIndexedGraph's doc comments: the payload read back is the one the same
// changes give on a GraphPayload's arrays (C-MODEL I-7's order: survivors keep their relative order,
// an updated node keeps its index, a new one appends).

import type { GraphEdge, GraphNode, GraphPayload } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import { createIndexedGraph } from './indexed-graph';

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
