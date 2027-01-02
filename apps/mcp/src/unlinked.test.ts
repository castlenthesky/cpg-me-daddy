// The calls with no CALLS edge (issue 127, C-MCP I-37), per unlinked.ts's doc: which queries are told of
// them, what the counts keep apart, and the same counts from a payload and from FalkorDB's rows. The
// counts on a real index are unlinked.integration.test.ts's.

import type { GraphPayload } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import {
  UNLINKED_CALLS_BY_NAME,
  readsCallEdges,
  unlinkedCallsIn,
  unlinkedCallsOf,
} from './unlinked';

describe('readsCallEdges: the queries that may read CALLS or REFERENCES', () => {
  it.each([
    ['CALLS named', 'MATCH (c:CALL)-[:CALLS]->(s:SYMBOL) RETURN s'],
    ['REFERENCES named', 'MATCH (m)-[r:REFERENCES]->(s) RETURN r'],
    ['one of several types', 'MATCH (a)-[:DEFINES|CALLS]->(b) RETURN b'],
    ['a type in backticks', 'MATCH (a)-[:`CALLS`]->(b) RETURN b'],
    ['a call that has no CALLS edge', 'MATCH (c:CALL) WHERE NOT (c)-[:CALLS]->() RETURN c'],
    ['a named edge with no type', 'MATCH (c:CALL)-[r]->(s) RETURN type(r), s'],
    ['a type read from a param', 'MATCH (a)-[r]->(b) WHERE type(r) = $t RETURN b'],
    ['an edge with nothing in its brackets', 'MATCH (a)-[]->(b) RETURN b'],
    ['an edge with properties and no type', 'MATCH (a)-[{status: "resolved"}]->(b) RETURN b'],
    ['a named one with properties and no type', 'MATCH (a)-[r {status: "x"}]->(b) RETURN b'],
    ['a variable length with no type', 'MATCH p = (a)-[*1..3]->(b) RETURN p'],
    ['a named variable length with no type', 'MATCH (a)-[r*]-(b) RETURN b'],
    ['a shortest path with no type', 'MATCH (a), (b) RETURN shortestPath((a)-[*]->(b))'],
    ['-->', 'MATCH (a)-->(b) RETURN b'],
    ['<--', 'MATCH (a)<--(b) RETURN b'],
    ['--', 'MATCH (a)--(b) RETURN b'],
    ['- - with a space, which FalkorDB takes', 'MATCH (a)- -(b) RETURN b'],
    ['spaces around an edge', 'MATCH (a) - [ r ] - (b) RETURN b'],
    ['a line break inside an edge', 'MATCH (a)-\n[\n r ]->(b) RETURN b'],
    ['a comment inside an edge', 'MATCH (a)-/* any */[r]->(b) RETURN b'],
    ['a typed edge, then an untyped one', 'MATCH (a)-[:DEFINES]->(b)-[x]->(c) RETURN c'],
    ['an edge inside a subquery', 'CALL { MATCH (a)-->(b) RETURN b LIMIT 1 } RETURN b'],
    ['a degree', 'MATCH (s:SYMBOL) WHERE indegree(s) = 0 RETURN s'],
    ['a degree, in capitals', 'MATCH (c:CALL) RETURN OUTDEGREE(c)'],
    ['a procedure', 'MATCH (m:METHOD) CALL algo.BFS(m, 3, null) YIELD nodes RETURN nodes'],
    ['a procedure with no brackets', 'CALL db.relationshipTypes'],
    ["a function that is not Cypher's", 'MATCH (m:METHOD) RETURN graph.neighbours(m)'],
  ])('%s: yes', (_what, query) => {
    expect(readsCallEdges(query)).toBe(true);
  });

  it.each([
    ['no edge', 'MATCH (f:FILE) RETURN count(f) AS files'],
    ['CALL nodes alone: every call is there, linked or not', 'MATCH (c:CALL) RETURN count(c)'],
    ['a CALL node with properties', 'MATCH (c:CALL {callee_name: $name}) RETURN c.file, c.range'],
    ['another type', 'MATCH (a:METHOD)-[:DEFINES]->(s:SYMBOL) RETURN s'],
    ['other types, named', 'MATCH (a)-[r:CFG|CDG*1..50]->(b) RETURN b'],
    ['another type behind a name in backticks', 'MATCH (a)-[`my edge`:CFG]->(b) RETURN b'],
    [
      'another type, with spaces and properties',
      'MATCH (a) <- [ r : IMPORTS {status: "resolved"} ] - (b) RETURN a',
    ],
    ['a type whose name holds another', 'MATCH (s)-[:HAS_CALL]->(c:CALL) RETURN c'],
    ['a list, an index and a subtraction', 'MATCH (c:CALL) RETURN [1, 2][0] - 1, labels(c)[0]'],
  ])('%s: no', (_what, query) => {
    expect(readsCallEdges(query)).toBe(false);
  });

  it('the listing query itself: no, its rows are the unlinked calls', () => {
    expect(readsCallEdges(UNLINKED_CALLS_BY_NAME)).toBe(false);
    expect(readsCallEdges(`${UNLINKED_CALLS_BY_NAME} LIMIT 5`)).toBe(true);
  });
});

/** One CALL of a.js with the resolver's answer on it, as the graph holds a call with no edge. */
const call = (id: string, status?: string, reason?: string) => ({
  id,
  type: 'CALL',
  data: {
    file: 'a.js',
    ...(status === undefined ? {} : { resolution_status: status }),
    ...(reason === undefined ? {} : { resolution_reason: reason }),
  },
});
const PAYLOAD: GraphPayload = {
  seq: -1,
  nodes: [
    { id: 's', type: 'SYMBOL', data: { fqn: 'a.f' } },
    call('linked'),
    call('twice'),
    call('u1', 'unresolved', 'receiver-unknown'),
    call('u2', 'unresolved', 'receiver-unknown'),
    call('u3', 'unresolved', 'no-definition'),
    call('dyn', 'dynamic'),
    call('lost'),
    call('b1', 'external', 'builtin'),
    call('b2', 'external'),
  ],
  edges: [
    { source: 'linked', target: 's', type: 'CALLS' },
    { source: 'twice', target: 's', type: 'CALLS' },
    { source: 'twice', target: 's', type: 'CALLS' },
    // Not links: another type, and no CALL's.
    { source: 'u1', target: 's', type: 'IN_SCOPE' },
  ],
};
/** By hand from PAYLOAD: 10 nodes less the SYMBOL are 9 calls, 2 of them linked and 2 external. */
const COUNTED = {
  total: 5,
  by_reason: { dynamic: 1, 'no-definition': 1, 'no-edge': 1, 'receiver-unknown': 2 },
  external: 2,
  of_calls: 9,
};

/** One row of UNLINKED_CALLS_QUERY. */
const row = (status: unknown, reason: unknown, linked: unknown, n: unknown) => ({
  status,
  reason,
  linked,
  n,
});

describe('the counts', () => {
  it('of a payload: by reason, else status, else no-edge; external ones apart; linked ones in neither', () => {
    expect(unlinkedCallsOf(PAYLOAD)).toStrictEqual(COUNTED);
  });

  it('keep their reasons in code-unit order', () => {
    expect(Object.keys(unlinkedCallsOf(PAYLOAD).by_reason)).toStrictEqual([
      'dynamic',
      'no-definition',
      'no-edge',
      'receiver-unknown',
    ]);
  });

  it('of an empty graph are zeros', () => {
    expect(unlinkedCallsOf({ seq: -1, nodes: [], edges: [] })).toStrictEqual({
      total: 0,
      by_reason: {},
      external: 0,
      of_calls: 0,
    });
  });

  it("of FalkorDB's rows are the payload's", () => {
    expect(
      unlinkedCallsIn([
        row('unresolved', 'receiver-unknown', false, 2),
        row(null, null, true, 2),
        row('external', 'builtin', false, 1),
        row('unresolved', 'no-definition', false, 1),
        row('external', null, false, 1),
        row(null, null, false, 1),
        row('dynamic', null, false, 1),
      ]),
    ).toStrictEqual(COUNTED);
  });

  it.each([
    ['no count', { status: null, reason: null, linked: true }],
    ['a negative count', { status: null, reason: null, linked: true, n: -1 }],
    ['a fractional count', { status: null, reason: null, linked: true, n: 1.5 }],
    ['no word on the link', { status: null, reason: null, n: 1 }],
  ])('a row with %s is no count: null, never a smaller number', (_what, bad) => {
    expect(unlinkedCallsIn([{ status: null, reason: null, linked: true, n: 1 }, bad])).toBeNull();
  });
});
