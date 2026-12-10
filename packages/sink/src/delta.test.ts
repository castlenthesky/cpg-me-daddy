// makeDelta, sinkError, classifyFailure and assertDeltaWellFormed, from the C-SINK text.

import type { GraphDelta, WorkspacePath } from '@cpg/model';
import { isWorkspacePath } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import {
  assertDeltaEdgesHeld,
  assertDeltaWellFormed,
  classifyFailure,
  makeDelta,
  sinkError,
} from './delta';

function wp(s: string): WorkspacePath {
  if (!isWorkspacePath(s)) throw new Error(`not a WorkspacePath: ${s}`);
  return s;
}

const parts = (over: Partial<GraphDelta> = {}): GraphDelta => ({
  seq: 3,
  file: wp('a.py'),
  revision_id: 'r',
  producer: 'code',
  addedNodes: [],
  addedEdges: [],
  removedNodeIds: [],
  ...over,
});

const thrown = (fn: () => void): unknown => {
  try {
    fn();
  } catch (error) {
    return error;
  }
  return undefined;
};

describe('makeDelta', () => {
  it('returns undefined when nothing changed (INV-3)', () => {
    expect(makeDelta(parts())).toBeUndefined();
    expect(makeDelta(parts({ removedSymbolIds: [] }))).toBeUndefined();
    expect(makeDelta(parts({ removedPackageIds: [] }))).toBeUndefined();
  });

  it.each([
    ['nodes', { addedNodes: [{ id: 'n', type: 'METHOD' }] }],
    ['edges only (INV-4)', { addedEdges: [{ source: 'a', target: 'b', type: 'CALLS' }] }],
    ['removals only', { removedNodeIds: ['n'] }],
    // BMO-147: a delta that only removes orphaned SYMBOLs changed something.
    ['SYMBOL removals only', { removedSymbolIds: ['`a.py`/'] }],
    // Schema version 15 (ND-17): a delta that only removes swept PACKAGEs changed something.
    ['PACKAGE removals only', { removedPackageIds: ['pkg:npm/yaml'] }],
  ])('returns the delta unchanged when it carries %s', (_label, over) => {
    const input = parts(over);
    expect(makeDelta(input)).toEqual(input);
  });
});

describe('sinkError and classifyFailure', () => {
  it('builds an Error named SinkError carrying kind, sinkId, seq and the extras', () => {
    const cause = new Error('socket');
    const e = sinkError('overloaded', 'memory', 7, 'queue full', { retryAfterMs: 50, cause });
    expect(e).toBeInstanceOf(Error);
    const { name, message, kind, sinkId, seq, retryAfterMs } = e;
    expect({ name, message, kind, sinkId, seq, retryAfterMs, cause: e.cause }).toEqual({
      name: 'SinkError',
      message: 'queue full',
      kind: 'overloaded',
      sinkId: 'memory',
      seq: 7,
      retryAfterMs: 50,
      cause,
    });
  });

  it.each(['transient', 'overloaded', 'out-of-order', 'malformed', 'permanent'] as const)(
    'classifies a SinkError of kind %s as itself',
    (kind) => {
      expect(classifyFailure(sinkError(kind, 's', 0, 'm'))).toBe(kind);
    },
  );

  it.each([
    ['a plain Error', new Error('boom')],
    ['a string', 'boom'],
    ['undefined', undefined],
    ['null', null],
    ['a SinkError look-alike with an unknown kind', { name: 'SinkError', kind: 'exploded' }],
    ['an object without the SinkError name', { kind: 'permanent' }],
  ])('classifies %s as transient (INV-13)', (_label, value) => {
    expect(classifyFailure(value)).toBe('transient');
  });
});

describe('assertDeltaWellFormed (INV-18)', () => {
  const prior = new Set(['a', 'b']);

  it('accepts edges onto prior nodes and onto nodes the same delta adds', () => {
    const d = parts({
      addedNodes: [{ id: 'c', type: 'METHOD' }],
      addedEdges: [
        { source: 'a', target: 'b', type: 'CALLS' },
        { source: 'c', target: 'a', type: 'CALLS' },
      ],
    });
    expect(thrown(() => assertDeltaWellFormed(d, prior, 'memory', 3))).toBeUndefined();
  });

  // Round two (review R7): a SYMBOL the delta removes as an orphan and re-adds is live too.
  it('applies removedSymbolIds before additions: an edge onto a removed-and-re-added SYMBOL is live', () => {
    const d = parts({
      removedSymbolIds: ['b'],
      addedNodes: [{ id: 'b', type: 'SYMBOL' }],
      addedEdges: [{ source: 'a', target: 'b', type: 'CALLS' }],
    });
    expect(thrown(() => assertDeltaWellFormed(d, prior, 'memory', 3))).toBeUndefined();
  });

  it('applies removals before additions: an edge onto a removed-and-re-added node is live', () => {
    const d = parts({
      removedNodeIds: ['b'],
      addedNodes: [{ id: 'b', type: 'METHOD' }],
      addedEdges: [{ source: 'a', target: 'b', type: 'CALLS' }],
    });
    expect(thrown(() => assertDeltaWellFormed(d, prior, 'memory', 3))).toBeUndefined();
  });

  it.each([
    ['a missing target', { addedEdges: [{ source: 'a', target: 'z', type: 'CALLS' }] }],
    ['a missing source', { addedEdges: [{ source: 'z', target: 'a', type: 'CALLS' }] }],
    [
      'an endpoint the same delta removes',
      { removedNodeIds: ['b'], addedEdges: [{ source: 'a', target: 'b', type: 'CALLS' }] },
    ],
    // BMO-147: a SYMBOL the delta removes as an orphan is gone too.
    [
      'an endpoint the same delta removes as an orphan SYMBOL',
      { removedSymbolIds: ['b'], addedEdges: [{ source: 'a', target: 'b', type: 'CALLS' }] },
    ],
    [
      'an endpoint the same delta removes as a swept PACKAGE',
      {
        removedPackageIds: ['b'],
        addedEdges: [{ source: 'a', target: 'b', type: 'IMPORTS_PACKAGE' }],
      },
    ],
    // Round two (review R7): the source end too.
    [
      'a source the same delta removes as an orphan SYMBOL',
      { removedSymbolIds: ['a'], addedEdges: [{ source: 'a', target: 'b', type: 'CALLS' }] },
    ],
  ])('throws a malformed SinkError for %s', (_label, over) => {
    const error = thrown(() => assertDeltaWellFormed(parts(over), prior, 'memory', 3));
    expect(classifyFailure(error)).toBe('malformed');
    expect(error).toMatchObject({ sinkId: 'memory', seq: 3 });
  });
});

/** What a call threw, as the fields a caller sees (undefined when it returned). */
const outcome = (fn: () => void): unknown => {
  const error = thrown(fn);
  if (!(error instanceof Error)) return error;
  // Round two (review 12): the sink id and seq the error names, too.
  const sinkId: unknown = 'sinkId' in error ? error.sinkId : undefined;
  const seq: unknown = 'seq' in error ? error.seq : undefined;
  return { name: error.name, kind: classifyFailure(error), message: error.message, sinkId, seq };
};

// BMO-153 part 2 (controller decision 169): the same check over a graph it asks instead of a set of
// every prior id. Expected values: assertDeltaWellFormed's, which the doc comment says it keeps.
describe('assertDeltaEdgesHeld (INV-18, decision 169)', () => {
  const prior = new Set(['a', 'b']);
  const CASES: readonly (readonly [string, Partial<GraphDelta>])[] = [
    [
      'prior and added ends',
      { addedNodes: [{ id: 'c', type: 'METHOD' }], addedEdges: [{ source: 'c', target: 'a' }] },
    ],
    [
      'a removed-and-re-added end',
      {
        removedNodeIds: ['b'],
        addedNodes: [{ id: 'b', type: 'METHOD' }],
        addedEdges: [{ source: 'a', target: 'b' }],
      },
    ],
    [
      'a removed-and-re-added SYMBOL',
      {
        removedSymbolIds: ['b'],
        addedNodes: [{ id: 'b', type: 'SYMBOL' }],
        addedEdges: [{ source: 'a', target: 'b' }],
      },
    ],
    ['a missing target', { addedEdges: [{ source: 'a', target: 'z', type: 'CALLS' }] }],
    ['a missing source', { addedEdges: [{ source: 'z', target: 'a' }] }],
    [
      'a removed end',
      { removedNodeIds: ['b'], addedEdges: [{ source: 'a', target: 'b', type: 'CALLS' }] },
    ],
    [
      'an orphan SYMBOL source',
      { removedSymbolIds: ['a'], addedEdges: [{ source: 'a', target: 'b' }] },
    ],
    [
      'two dangling edges, the first named',
      {
        addedEdges: [
          { source: 'a', target: 'b' },
          { source: 'a', target: 'y' },
          { source: 'x', target: 'a' },
        ],
      },
    ],
  ];

  it.each(CASES)('refuses or accepts %s as assertDeltaWellFormed does', (_label, over) => {
    const d = parts(over);
    // Round two (review 12): a sink id other than 'memory' and a seq other than the delta's.
    const got = outcome(() => assertDeltaEdgesHeld(d, (id) => prior.has(id), 'other', 9));
    expect(got).toEqual(outcome(() => assertDeltaWellFormed(d, prior, 'other', 9)));
  });

  it('names the first dangling edge, and asks only about the ends of added edges', () => {
    const asked: string[] = [];
    const held = (id: string): boolean => {
      asked.push(id);
      return prior.has(id);
    };
    const d = parts({
      removedNodeIds: ['b'],
      addedNodes: [{ id: 'c', type: 'METHOD' }],
      addedEdges: [
        { source: 'c', target: 'a', type: 'CALLS' },
        { source: 'a', target: 'y', type: 'CALLS' },
        { source: 'x', target: 'b', type: 'CALLS' },
      ],
    });
    expect(outcome(() => assertDeltaEdgesHeld(d, held, 'other', 9))).toEqual({
      name: 'SinkError',
      kind: 'malformed',
      message: 'dangling edge a -> y (type=CALLS)',
      sinkId: 'other',
      seq: 9,
    });
    expect(asked.filter((id) => !['a', 'c', 'y'].includes(id))).toEqual([]);
    expect(asked.length).toBeLessThanOrEqual(4);
    asked.length = 0;
    assertDeltaEdgesHeld(
      parts({ removedNodeIds: ['a'], addedNodes: [{ id: 'c', type: 'TAG' }] }),
      held,
      'memory',
      3,
    );
    expect(asked).toEqual([]);
  });

  it('throws the TypeError assertDeltaWellFormed throws for a list that is not iterable', () => {
    // The same check as seen by an untyped producer (method parameters are bivariant).
    const loose: {
      edges(delta: unknown, held: (id: string) => boolean, sinkId: string, seq: number): void;
      set(delta: unknown, prior: ReadonlySet<string>, sinkId: string, seq: number): void;
    } = { edges: assertDeltaEdgesHeld, set: assertDeltaWellFormed };
    for (const broken of [
      { ...parts(), removedNodeIds: null },
      { ...parts(), addedNodes: 7 },
      { ...parts(), addedEdges: undefined },
      { ...parts(), addedNodes: [null] },
    ]) {
      const got = outcome(() => loose.edges(broken, (id) => prior.has(id), 'memory', 3));
      expect(got).toEqual(outcome(() => loose.set(broken, prior, 'memory', 3)));
      expect(got).toMatchObject({ name: 'TypeError' });
    }
  });

  // After the implementation (sabotage #70): the message names an untyped edge's type as empty, as
  // assertDeltaWellFormed's text always has (`type=${edge.type ?? ''}`).
  it('names an untyped dangling edge with an empty type', () => {
    const d = parts({ addedEdges: [{ source: 'a', target: 'z' }] });
    expect(outcome(() => assertDeltaEdgesHeld(d, (id) => prior.has(id), 'memory', 3))).toEqual({
      name: 'SinkError',
      kind: 'malformed',
      message: 'dangling edge a -> z (type=)',
      sinkId: 'memory',
      seq: 3,
    });
  });
});
