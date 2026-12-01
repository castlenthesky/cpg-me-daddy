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

  it('gives a repeated node id its first place and its last node', () => {
    const later = n(MOD.id, 'MODULE', 'a.py', { name: 'second' });
    const graph = createIndexedGraph({ seq: 0, nodes: [MOD, TAG, later], edges: [] });
    expect(graph.payload().nodes).toStrictEqual([later, TAG]);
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
