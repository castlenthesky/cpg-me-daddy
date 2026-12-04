// The per-payload declaration index (U10.1 part 1b.1, C-MCP I-16, I-17). Expected values follow
// graph-index.ts's field rules and 04-schema's reconciliation rule (a node is stale unless its
// revision_id equals its FILE's), read off the hand-built payload below.

import type { GraphPayload } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import { indexOf } from './graph-index';
import type { Declaration } from './graph-index';

const A = 'src/a.py';
const B = 'src/b.ts';

const PAYLOAD: GraphPayload = {
  seq: -1,
  nodes: [
    // FILE a: version 3. Its data.fqn must never be taken as a declaration's fqn.
    {
      id: 'file:src/a.py',
      type: 'FILE',
      name: 'a.py',
      data: { path: A, revision_id: 'R1', version: 3, status: 'ready', fqn: 'WRONG' },
    },
    // FILE b: a version that is not a number.
    {
      id: 'file:src/b.ts',
      type: 'FILE',
      name: 'b.ts',
      data: { path: B, revision_id: 'R2', version: '2' },
    },
    {
      id: 'mod',
      type: 'MODULE',
      name: 'src.a',
      data: { name: 'src.a', file: A, revision_id: 'R1', range: '1:0-20:0', status: 'ready' },
    },
    // The top-level name differs from data.name: data.name is the declaration's.
    {
      id: 'cls',
      type: 'TYPE_DECL',
      name: 'BoxDisplay',
      data: {
        name: 'Box',
        kind: 'class',
        exported: true,
        file: A,
        revision_id: 'R1',
        range: '2:0-9:5',
        name_range: '2:6-2:9',
        status: 'ready',
      },
    },
    {
      id: 'grow',
      type: 'METHOD',
      name: 'grow',
      data: {
        name: 'grow',
        kind: 'method',
        signature: 'grow(self, n)',
        exported: false,
        file: A,
        revision_id: 'R1',
        range: '3:4-5:8',
        name_range: '3:8-3:12',
        status: 'indexing',
      },
    },
    // Revision behind its FILE; exported not a boolean; no DEFINES.
    {
      id: 'old',
      type: 'METHOD',
      name: 'old',
      data: {
        name: 'old',
        kind: 'function',
        exported: 'yes',
        file: A,
        revision_id: 'R0',
        status: 'ready',
      },
    },
    // No status; a name_range that is not a string; two DEFINES, the first to a SYMBOL with no string fqn.
    {
      id: 'size',
      type: 'MEMBER',
      name: 'size',
      data: {
        name: 'size',
        file: B,
        revision_id: 'R2',
        range: '4:2-4:20',
        name_range: 7,
        type_text: 'number',
      },
    },
    // A file with no FILE node; a kind that is not a string.
    {
      id: 'ghost',
      type: 'TYPE_DECL',
      name: 'Ghost',
      data: { name: 'Ghost', kind: 7, file: 'src/gone.py', revision_id: 'R9', status: 'ready' },
    },
    // No revision_id at all.
    {
      id: 'norev',
      type: 'METHOD',
      name: 'norev',
      data: { name: 'norev', kind: 'function', file: B, status: 'ready' },
    },
    // Not declarations: other types, and a METHOD without data.file or with a non-string name.
    { id: 'param', type: 'PARAM', name: 'n', data: { name: 'n', file: A, revision_id: 'R1' } },
    { id: 'call', type: 'CALL', data: { callee_name: 'grow', file: A, revision_id: 'R1' } },
    { id: 'nofile', type: 'METHOD', name: 'nofile', data: { name: 'nofile', revision_id: 'R1' } },
    { id: 'noname', type: 'METHOD', name: 'noname', data: { name: 5, file: A, revision_id: 'R1' } },
    { id: 'sym:mod', type: 'SYMBOL', data: { fqn: '`src/a.py`/' } },
    { id: 'sym:Box', type: 'SYMBOL', data: { fqn: '`src/a.py`/Box#' } },
    { id: 'sym:grow', type: 'SYMBOL', data: { fqn: '`src/a.py`/Box#grow().' } },
    { id: 'sym:called', type: 'SYMBOL', data: { fqn: '`src/a.py`/called().' } },
    { id: 'sym:size-bad', type: 'SYMBOL', data: { fqn: 12 } },
    { id: 'sym:size', type: 'SYMBOL', data: { fqn: '`src/b.ts`/C#size.' } },
  ],
  edges: [
    { source: 'mod', target: 'sym:mod', type: 'DEFINES' },
    { source: 'cls', target: 'file:src/a.py', type: 'DEFINES' },
    { source: 'cls', target: 'sym:Box', type: 'DEFINES' },
    { source: 'grow', target: 'sym:called', type: 'CALLS' },
    { source: 'grow', target: 'sym:grow', type: 'DEFINES' },
    { source: 'size', target: 'sym:size-bad', type: 'DEFINES' },
    { source: 'size', target: 'sym:size', type: 'DEFINES' },
  ],
};

const EXPECTED: readonly Declaration[] = [
  {
    id: 'mod',
    name: 'src.a',
    kind: 'module',
    fqn: '`src/a.py`/',
    file: A,
    range: '1:0-20:0',
    name_range: null,
    signature: null,
    exported: null,
    status: 'ready',
    file_version: 3,
    stale: false,
  },
  {
    id: 'cls',
    name: 'Box',
    kind: 'class',
    fqn: '`src/a.py`/Box#',
    file: A,
    range: '2:0-9:5',
    name_range: '2:6-2:9',
    signature: null,
    exported: true,
    status: 'ready',
    file_version: 3,
    stale: false,
  },
  {
    id: 'grow',
    name: 'grow',
    kind: 'method',
    fqn: '`src/a.py`/Box#grow().',
    file: A,
    range: '3:4-5:8',
    name_range: '3:8-3:12',
    signature: 'grow(self, n)',
    exported: false,
    status: 'indexing',
    file_version: 3,
    stale: true,
  },
  {
    id: 'old',
    name: 'old',
    kind: 'function',
    fqn: null,
    file: A,
    range: null,
    name_range: null,
    signature: null,
    exported: null,
    status: 'ready',
    file_version: 3,
    stale: true,
  },
  {
    id: 'size',
    name: 'size',
    kind: 'member',
    fqn: '`src/b.ts`/C#size.',
    file: B,
    range: '4:2-4:20',
    name_range: null,
    signature: null,
    exported: null,
    status: null,
    file_version: null,
    stale: false,
  },
  {
    id: 'ghost',
    name: 'Ghost',
    kind: null,
    fqn: null,
    file: 'src/gone.py',
    range: null,
    name_range: null,
    signature: null,
    exported: null,
    status: 'ready',
    file_version: null,
    stale: true,
  },
  {
    id: 'norev',
    name: 'norev',
    kind: 'function',
    fqn: null,
    file: B,
    range: null,
    name_range: null,
    signature: null,
    exported: null,
    status: 'ready',
    file_version: null,
    stale: true,
  },
];

/** The stale flag of one METHOD in x.py, beside a FILE x.py at revision R. */
function staleWith(data: Record<string, unknown>): boolean[] {
  return indexOf({
    seq: -1,
    nodes: [
      { id: 'f', type: 'FILE', data: { path: 'x.py', revision_id: 'R' } },
      { id: 'm', type: 'METHOD', data: { name: 'm', file: 'x.py', ...data } },
    ],
    edges: [],
  }).declarations.map((d) => d.stale);
}

describe('indexOf: declarations', () => {
  it('lists MODULE, TYPE_DECL, METHOD and MEMBER nodes with a string name and file, in payload order, by the field rules', () => {
    expect(indexOf(PAYLOAD).declarations).toStrictEqual(EXPECTED);
  });

  it('is empty for a payload with no declarations', () => {
    expect(indexOf({ seq: -1, nodes: [], edges: [] }).declarations).toStrictEqual([]);
  });

  it('is fresh only when the revision equals the FILE revision and the status is ready or absent', () => {
    expect(staleWith({ revision_id: 'R', status: 'ready' })).toStrictEqual([false]);
    expect(staleWith({ revision_id: 'R' })).toStrictEqual([false]);
    expect(staleWith({ revision_id: 'R', status: 'stale' })).toStrictEqual([true]);
    expect(staleWith({ revision_id: 'R', status: 'error' })).toStrictEqual([true]);
    expect(staleWith({ revision_id: 'S', status: 'ready' })).toStrictEqual([true]);
    expect(staleWith({ revision_id: 1, status: 'ready' })).toStrictEqual([true]);
  });

  it('is stale when neither the node nor its FILE carries a revision (not both strings)', () => {
    const d = indexOf({
      seq: -1,
      nodes: [
        { id: 'f', type: 'FILE', data: { path: 'x.py' } },
        { id: 'm', type: 'METHOD', data: { name: 'm', file: 'x.py', status: 'ready' } },
      ],
      edges: [],
    }).declarations;
    expect(d.map((x) => x.stale)).toStrictEqual([true]);
  });
});

describe('indexOf: field rules, round two', () => {
  it('is stale when both revisions are the same value but not strings', () => {
    const d = indexOf({
      seq: -1,
      nodes: [
        { id: 'f', type: 'FILE', data: { path: 'x.py', revision_id: 1 } },
        {
          id: 'm',
          type: 'METHOD',
          data: { name: 'm', file: 'x.py', revision_id: 1, status: 'ready' },
        },
      ],
      edges: [],
    }).declarations;
    expect(d.map((x) => x.stale)).toStrictEqual([true]);
  });

  it('takes the fqn of the first of two qualifying DEFINES edges', () => {
    const d = indexOf({
      seq: -1,
      nodes: [
        { id: 'm', type: 'METHOD', data: { name: 'm', file: 'x.py' } },
        { id: 's1', type: 'SYMBOL', data: { fqn: 'first' } },
        { id: 's2', type: 'SYMBOL', data: { fqn: 'second' } },
      ],
      edges: [
        { source: 'm', target: 's1', type: 'DEFINES' },
        { source: 'm', target: 's2', type: 'DEFINES' },
      ],
    }).declarations;
    expect(d.map((x) => x.fqn)).toStrictEqual(['first']);
  });
});

describe('indexOf: one index per payload object (I-17)', () => {
  it('gives the same object for the same payload', () => {
    expect(indexOf(PAYLOAD)).toBe(indexOf(PAYLOAD));
  });

  it('gives another object, with equal declarations, for an equal copy', () => {
    const copy: GraphPayload = { ...PAYLOAD };
    expect(indexOf(copy)).not.toBe(indexOf(PAYLOAD));
    expect(indexOf(copy).declarations).toStrictEqual(EXPECTED);
  });

  it('keeps each payload index while another payload is indexed (round two)', () => {
    let reads = 0;
    const p: GraphPayload = {
      seq: -1,
      get nodes() {
        reads += 1;
        return PAYLOAD.nodes;
      },
      get edges() {
        reads += 1;
        return PAYLOAD.edges;
      },
    };
    const first = indexOf(p);
    const afterFirst = reads;
    indexOf({ ...PAYLOAD });
    expect(indexOf(p)).toBe(first);
    expect(reads).toBe(afterFirst);
  });

  it('reads the payload only on the first call for it', () => {
    let reads = 0;
    const counted: GraphPayload = {
      seq: -1,
      get nodes() {
        reads += 1;
        return PAYLOAD.nodes;
      },
      get edges() {
        reads += 1;
        return PAYLOAD.edges;
      },
    };
    indexOf(counted);
    const afterFirst = reads;
    expect(afterFirst).toBeGreaterThan(0);
    indexOf(counted);
    indexOf(counted);
    expect(reads).toBe(afterFirst);
  });
});
