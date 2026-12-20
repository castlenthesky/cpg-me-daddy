// LiveGraph (delta.ts): applyGraphDelta in place. applyGraphDelta is the oracle: its semantics are
// pinned by index.property.test.ts and index.test.ts, so after every delta of a random sequence
// LiveGraph must give its outcome and its payload, order included.
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  applyGraphDelta,
  createLiveGraph,
  toWorkspacePath,
  type GraphDelta,
  type GraphEdge,
  type GraphNode,
  type GraphPayload,
  type PropertyOwner,
} from './index';

// A small id alphabet, so removals, re-adds, repeated copies and merges collide.
const id = fc.constantFrom('a', 'b', 'c', 'd', 'e', 'f');
const nodeLabel = fc.constantFrom('FILE', 'DIRECTORY', 'METHOD', 'SYMBOL', 'x-unknown');
const dataKey = fc.constantFrom('path', 'content_hash', 'language', 'interface_hash', 'loc', 'zz');
const data = fc.dictionary(dataKey, fc.integer({ min: 0, max: 3 }), { maxKeys: 4 });
const node: fc.Arbitrary<GraphNode> = fc.record(
  { id, type: nodeLabel, name: fc.constantFrom('n1', 'n2'), data },
  { requiredKeys: ['id', 'type'] },
);
const edge: fc.Arbitrary<GraphEdge> = fc.record({
  source: id,
  target: id,
  type: fc.constantFrom('E1', 'E2'),
});
const producer = fc.constantFrom<PropertyOwner>('filesystem', 'code');
const file = toWorkspacePath('/w', '/w/a.ts');

const payload: fc.Arbitrary<GraphPayload> = fc.record({
  seq: fc.integer({ min: -1, max: 3 }),
  nodes: fc.array(node, { maxLength: 10 }),
  edges: fc.array(edge, { maxLength: 10 }),
});

/** A delta body; its seq is set from the graph it meets (mostly next, sometimes stale or a gap). */
const body = fc.record({
  seqStep: fc.constantFrom(1, 1, 1, 1, 1, 0, 2),
  producer,
  addedNodes: fc.array(node, { maxLength: 4 }),
  addedEdges: fc.array(edge, { maxLength: 4 }),
  removedNodeIds: fc.array(id, { maxLength: 3 }),
  removedSymbolIds: fc.option(fc.array(id, { maxLength: 2 }), { nil: undefined }),
});

function deltaFor(
  seq: number,
  b: typeof body extends fc.Arbitrary<infer T> ? T : never,
): GraphDelta {
  return {
    seq: seq + b.seqStep,
    file,
    revision_id: 'r',
    producer: b.producer,
    addedNodes: b.addedNodes,
    addedEdges: b.addedEdges,
    removedNodeIds: b.removedNodeIds,
    ...(b.removedSymbolIds !== undefined ? { removedSymbolIds: b.removedSymbolIds } : {}),
  };
}

describe('LiveGraph equals applyGraphDelta', () => {
  it('outcome and payload after every delta of a random sequence', () => {
    fc.assert(
      fc.property(payload, fc.array(body, { maxLength: 12 }), (generated, bodies) => {
        // fast-check's record has no prototype; a held payload is a plain object.
        const start: GraphPayload = { ...generated };
        let pure = start;
        const live = createLiveGraph(start);
        for (const b of bodies) {
          const delta = deltaFor(pure.seq, b);
          const want = applyGraphDelta(pure, delta);
          const got = live.apply(delta);
          const payloadless =
            want.outcome === 'applied' || want.outcome === 'already-applied'
              ? { outcome: want.outcome }
              : want;
          expect(got).toStrictEqual(payloadless);
          if (want.outcome === 'applied') pure = want.payload;
          expect(live.payload()).toStrictEqual(pure);
          expect(live.seq).toBe(pure.seq);
          expect(live.nodeCount).toBe(pure.nodes.length);
          expect(live.edgeCount).toBe(pure.edges.length);
          for (const n of pure.nodes) {
            expect(live.node(n.id)).toStrictEqual(pure.nodes.find((m) => m.id === n.id));
          }
        }
      }),
      { numRuns: 500 },
    );
  });

  it('does not change the payload it was given', () => {
    const start: GraphPayload = {
      seq: 0,
      nodes: [{ id: 'a', type: 'x-unknown' }],
      edges: [{ source: 'a', target: 'a' }],
    };
    const before = structuredClone(start);
    const live = createLiveGraph(start);
    live.apply({
      seq: 1,
      file,
      revision_id: 'r',
      producer: 'code',
      addedNodes: [{ id: 'b', type: 'x-unknown' }],
      addedEdges: [],
      removedNodeIds: ['a'],
    });
    expect(start).toStrictEqual(before);
    expect(live.payload().nodes.map((n) => n.id)).toEqual(['b']);
  });

  it('agrees through compaction, when most slots have been freed', () => {
    const many: GraphNode[] = Array.from({ length: 3000 }, (_, i) => ({
      id: `n${String(i)}`,
      type: 'x-unknown',
    }));
    const start: GraphPayload = {
      seq: 0,
      nodes: many,
      edges: many.slice(1).map((n, i) => ({ source: `n${String(i)}`, target: n.id })),
    };
    let pure = start;
    const live = createLiveGraph(start);
    const deltas: GraphDelta[] = [
      {
        seq: 1,
        file,
        revision_id: 'r',
        producer: 'code',
        addedNodes: [{ id: 'n5', type: 'x-unknown', name: 'back' }],
        addedEdges: [{ source: 'n5', target: 'n2999' }],
        removedNodeIds: many.slice(0, 2600).map((n) => n.id),
      },
      {
        seq: 2,
        file,
        revision_id: 'r',
        producer: 'code',
        addedNodes: [{ id: 'n2999', type: 'x-unknown', name: 'merged' }],
        addedEdges: [],
        removedNodeIds: ['n2700'],
      },
    ];
    for (const delta of deltas) {
      const want = applyGraphDelta(pure, delta);
      if (want.outcome !== 'applied') throw new Error(`expected applied, got ${want.outcome}`);
      pure = want.payload;
      expect(live.apply(delta)).toStrictEqual({ outcome: 'applied' });
      expect(live.payload()).toStrictEqual(pure);
    }
  });

  // The point of LiveGraph: a delta reads the nodes it names, not the whole graph.
  it('reads only the nodes a delta names', () => {
    let reads = 0;
    const counted = (i: number): GraphNode => ({
      get id() {
        reads += 1;
        return `n${String(i)}`;
      },
      get type() {
        reads += 1;
        return 'x-unknown';
      },
    });
    const live = createLiveGraph({
      seq: 0,
      nodes: Array.from({ length: 5000 }, (_, i) => counted(i)),
      edges: [],
    });
    reads = 0;
    const result = live.apply({
      seq: 1,
      file,
      revision_id: 'r',
      producer: 'code',
      addedNodes: [{ id: 'n7', type: 'x-unknown', name: 'merged' }],
      addedEdges: [{ source: 'n7', target: 'n8' }],
      removedNodeIds: ['n9'],
    });
    expect(result).toStrictEqual({ outcome: 'applied' });
    // The merge reads n7's type (and its fields to merge); nothing else is touched.
    expect(reads).toBeLessThan(10);
  });
});
