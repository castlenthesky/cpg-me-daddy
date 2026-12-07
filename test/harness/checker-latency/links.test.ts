// BMO-161 RED (controller decision 323): the CALLS links, what a configuration adds, where it
// overrules python-path, and the precision draw. Expected values from links.ts's contract by hand;
// the draw's order from node:crypto's sha256, an independent reference.
import { createHash } from 'node:crypto';
import type { GraphPayload } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import { addedLinks, callsLinks, draw, linkedCalls, overruled, type Link } from './links';

const link = (
  call: string,
  target: string,
  status = 'resolved',
  resolvedBy = 'python-path',
  confidence: number | null = 0.8,
): Link => ({ call, target, status, resolvedBy, confidence });

describe('callsLinks and linkedCalls', () => {
  const payload: GraphPayload = {
    seq: 0,
    nodes: [
      { id: 'file:a.py:CALL:f:0', type: 'CALL' },
      { id: 'file:a.py:CALL:f:1', type: 'CALL' },
      { id: 'file:a.py:CALL:f:2', type: 'CALL' },
      { id: 'file:a.py:CALL:f:3', type: 'CALL' },
      { id: 'file:a.py:METHOD:f', type: 'METHOD' },
    ],
    edges: [
      {
        source: 'file:a.py:CALL:f:1',
        target: '`b.py`/g().',
        type: 'CALLS',
        data: { status: 'ambiguous', resolvedBy: 'python-path', confidence: 0.5 },
      },
      // An I11 edge: no resolvedBy, no confidence.
      {
        source: 'file:a.py:CALL:f:0',
        target: '`a.py`/h().',
        type: 'CALLS',
        data: { status: 'resolved' },
      },
      {
        source: 'file:a.py:CALL:f:0',
        target: '`a.py`/b().',
        type: 'CALLS',
        data: { status: 'resolved', resolvedBy: 'basedpyright', confidence: 1 },
      },
      {
        source: 'file:a.py:CALL:f:2',
        target: 'site . builtin/len().',
        type: 'CALLS',
        data: { status: 'external', resolvedBy: 'python-path', confidence: 1 },
      },
      // No data at all.
      { source: 'file:a.py:CALL:f:3', target: '`a.py`/z().', type: 'CALLS' },
      { source: 'file:a.py:IMPORT:$root:0', target: '`b.py`/g().', type: 'IMPORTS' },
    ],
  };

  it('every CALLS edge, sorted by call then target, with the fallbacks for missing data', () => {
    expect(callsLinks(payload)).toEqual([
      link('file:a.py:CALL:f:0', '`a.py`/b().', 'resolved', 'basedpyright', 1),
      link('file:a.py:CALL:f:0', '`a.py`/h().', 'resolved', 'extractor', null),
      link('file:a.py:CALL:f:1', '`b.py`/g().', 'ambiguous', 'python-path', 0.5),
      link('file:a.py:CALL:f:2', 'site . builtin/len().', 'external', 'python-path', 1),
      link('file:a.py:CALL:f:3', '`a.py`/z().', '-', 'extractor', null),
    ]);
  });

  it('linked: distinct calls with a resolved or external edge (not ambiguous, not unknown status)', () => {
    expect(linkedCalls(payload)).toEqual({ calls: 4, linked: 2 });
  });
});

describe('addedLinks', () => {
  const base = [
    link('c:1', 't:x'),
    link('c:2', 't:y', 'ambiguous'),
    link('c:3', 't:z', 'resolved', 'extractor', null),
  ];

  it("other's resolved or external links whose pair base lacks, in other's order", () => {
    const other = [
      link('c:9', 't:n', 'resolved', 'basedpyright', 1),
      // Same pair as base: not added, whatever the status or resolver.
      link('c:1', 't:x', 'resolved', 'basedpyright', 1),
      link('c:2', 't:y', 'resolved', 'basedpyright', 1),
      // Same call, another target: added.
      link('c:1', 't:other', 'external', 'basedpyright', 1),
      // An ambiguous link is never an added link.
      link('c:8', 't:m', 'ambiguous', 'basedpyright', 1),
      link('c:7', 't:k', 'unresolved', 'basedpyright', 1),
    ];
    expect(addedLinks(base, other)).toEqual([
      link('c:9', 't:n', 'resolved', 'basedpyright', 1),
      link('c:1', 't:other', 'external', 'basedpyright', 1),
    ]);
  });
});

describe('overruled', () => {
  it('calls python-path answered in base whose target set changed in other, by call', () => {
    const base = [
      link('c:2', 't:a'),
      link('c:1', 't:b', 'external'),
      link('c:3', 't:c', 'ambiguous'),
      // Not python-path's: never overruled, whatever other says.
      link('c:4', 't:d', 'resolved', 'extractor', null),
      // Unchanged target set: not overruled.
      link('c:5', 't:e'),
      // A python-path link of a status that is not an answer: not counted.
      link('c:6', 't:f', 'unresolved'),
    ];
    const other = [
      link('c:1', 't:other', 'resolved', 'basedpyright', 1),
      link('c:2', 't:a', 'resolved', 'basedpyright', 1),
      link('c:2', 't:extra', 'resolved', 'basedpyright', 1),
      link('c:4', 't:zz', 'resolved', 'basedpyright', 1),
      link('c:5', 't:e', 'resolved', 'basedpyright', 1),
      link('c:6', 't:g', 'resolved', 'basedpyright', 1),
    ];
    expect(overruled(base, other)).toEqual([
      { call: 'c:1', before: [link('c:1', 't:b', 'external')], after: [other[0]] },
      { call: 'c:2', before: [link('c:2', 't:a')], after: [other[1], other[2]] },
      // c:3 has no link in other at all.
      { call: 'c:3', before: [link('c:3', 't:c', 'ambiguous')], after: [] },
    ]);
  });
});

const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

describe('draw', () => {
  const pool = Array.from({ length: 9 }, (_, i) => link(`c:${String(i)}`, `t:${String(i % 4)}`));
  const order = (seed: string) =>
    pool.toSorted((a, b) =>
      sha(`${seed}:${a.call} -> ${a.target}`) < sha(`${seed}:${b.call} -> ${b.target}`) ? -1 : 1,
    );

  it('the first n by rank of "<call> -> <target>"', () => {
    expect(draw(pool, 4, '161')).toEqual(order('161').slice(0, 4));
  });

  it('another seed, another draw; the whole pool when n exceeds it; the pool untouched', () => {
    const copy = [...pool];
    expect(draw(pool, 50, 'x')).toEqual(order('x'));
    expect(pool).toEqual(copy);
  });
});
