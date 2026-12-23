// The per-payload declaration index (U10.1 parts 1b.1 and 1b.2, C-MCP I-16, I-17, I-18). Expected values follow
// graph-index.ts's field rules and 04-schema's reconciliation rule (a node is stale unless its
// revision_id equals its FILE's), read off the hand-built payload below.

import type { GraphPayload } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import { entryNotReady, fileNotReady, indexOf } from './graph-index';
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

/** The fqns of one METHOD `m` whose one DEFINES edge targets the id `s`, beside `nodes`. */
const fqnsBeside = (nodes: GraphPayload['nodes']) =>
  indexOf({
    seq: -1,
    nodes: [{ id: 'm', type: 'METHOD', data: { name: 'm', file: 'x.py' } }, ...nodes],
    edges: [{ source: 'm', target: 's', type: 'DEFINES' }],
  }).declarations.map((x) => x.fqn);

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

  // Of two nodes with one id, the payload's node for the id is the later one: the rule the index
  // kept before R9 (a Map of every node by id) and keeps after it (a map of SYMBOL ids only).
  it('reads a DEFINES target through the last node with its id', () => {
    expect(
      fqnsBeside([
        { id: 's', type: 'SYMBOL', data: { fqn: 'early' } },
        { id: 's', type: 'SYMBOL', data: { fqn: 'late' } },
      ]),
    ).toStrictEqual(['late']);
    expect(
      fqnsBeside([
        { id: 's', type: 'SYMBOL', data: { fqn: 'early' } },
        { id: 's', type: 'TAG', data: { fqn: 'tag' } },
      ]),
    ).toStrictEqual([null]);
    expect(
      fqnsBeside([
        { id: 's', type: 'TAG', data: { fqn: 'tag' } },
        { id: 's', type: 'SYMBOL', data: { fqn: 'late' } },
      ]),
    ).toStrictEqual(['late']);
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

// Part 1b.2: the FILE entries and each declaration's declaring declaration (graph-index.ts's doc).

const T = 'src/t.py';

const TREE: GraphPayload = {
  seq: -1,
  nodes: [
    {
      id: 'file:src/t.py',
      type: 'FILE',
      data: {
        path: T,
        language: 'python',
        status: 'ready',
        version: 4,
        loc: 30,
        revision_id: 'RT',
        content_hash: 'RT',
      },
    },
    // Every FILE field of the wrong type: each is null.
    {
      id: 'file:src/odd.py',
      type: 'FILE',
      data: {
        path: 'src/odd.py',
        language: 5,
        status: 7,
        version: '4',
        loc: '30',
        revision_id: 9,
        error_reason: 4,
        stale_reason: 6,
      },
    },
    // A second FILE at T: the first one wins.
    {
      id: 'file:src/t.py#2',
      type: 'FILE',
      data: {
        path: T,
        language: 'typescript',
        status: 'stale',
        stale_reason: 'file:src/z.py',
        version: 9,
        revision_id: 'RX',
      },
    },
    // No string path: not an entry. A DIRECTORY with a path: not a FILE.
    { id: 'file:nopath', type: 'FILE', data: { path: 3, revision_id: 'RN' } },
    { id: 'dir:src', type: 'DIRECTORY', data: { path: 'src', name: 'src' } },
    { id: 'mod', type: 'MODULE', data: { name: 't', file: T, revision_id: 'RT' } },
    { id: 'cls', type: 'TYPE_DECL', data: { name: 'C', file: T, revision_id: 'RT' } },
    { id: 'm1', type: 'METHOD', data: { name: 'm1', file: T, revision_id: 'RT' } },
    { id: 'inner', type: 'METHOD', data: { name: 'inner', file: T, revision_id: 'RT' } },
    { id: 'mem', type: 'MEMBER', data: { name: 'x', file: T, revision_id: 'RT' } },
    { id: 'm2', type: 'METHOD', data: { name: 'm2', file: T, revision_id: 'RT' } },
    { id: 'loop', type: 'METHOD', data: { name: 'loop', file: T, revision_id: 'RT' } },
    { id: 'late', type: 'METHOD', data: { name: 'late', file: T, revision_id: 'RT' } },
    // Not declarations.
    { id: 'imp', type: 'IMPORT', data: { name: 'os', file: T, revision_id: 'RT' } },
    { id: 'p', type: 'PARAM', data: { name: 'self', file: T, revision_id: 'RT' } },
    { id: 'noname', type: 'METHOD', data: { name: 1, file: T, revision_id: 'RT' } },
  ],
  edges: [
    { source: 'mod', target: 'cls', type: 'DECLARES' },
    { source: 'cls', target: 'm1', type: 'DECLARES' },
    { source: 'm1', target: 'inner', type: 'DECLARES' },
    { source: 'cls', target: 'mem', type: 'DECLARES' },
    // m2: declared twice; the first edge in payload order wins.
    { source: 'cls', target: 'm2', type: 'DECLARES' },
    { source: 'mod', target: 'm2', type: 'DECLARES' },
    // A self-loop is not a parent; nor is another edge type, an untyped edge, or a source that is
    // not a declaration.
    { source: 'loop', target: 'loop', type: 'DECLARES' },
    { source: 'mod', target: 'loop', type: 'CONTAINS' },
    { source: 'mod', target: 'late' },
    { source: 'noname', target: 'late', type: 'DECLARES' },
    { source: 'imp', target: 'late', type: 'DECLARES' },
    { source: 'file:src/t.py', target: 'late', type: 'DECLARES' },
    // So late's parent is the first DECLARES from a declaration: m1.
    { source: 'm1', target: 'late', type: 'DECLARES' },
    { source: 'mod', target: 'late', type: 'DECLARES' },
    // A DECLARES to a node that is not a declaration gives no entry.
    { source: 'mod', target: 'imp', type: 'DECLARES' },
    { source: 'm1', target: 'p', type: 'DECLARES' },
    { source: 'mod', target: 'noname', type: 'DECLARES' },
  ],
};

describe('indexOf: files (part 1b.2)', () => {
  it('keys every FILE with a string path by it, the first of two winning, each field by its rule', () => {
    // Sprint 90g: id is the node's own, the first FILE's at T (not file:src/t.py#2's).
    expect(Object.fromEntries(indexOf(TREE).files)).toStrictEqual({
      [T]: {
        id: 'file:src/t.py',
        path: T,
        language: 'python',
        status: 'ready',
        error_reason: null,
        stale_reason: null,
        syntax_error: null,
        unextracted: null,
        version: 4,
        loc: 30,
        revision_id: 'RT',
      },
      'src/odd.py': {
        id: 'file:src/odd.py',
        path: 'src/odd.py',
        language: null,
        status: null,
        error_reason: null,
        stale_reason: null,
        syntax_error: null,
        unextracted: null,
        version: null,
        loc: null,
        revision_id: null,
      },
    });
  });

  it('gives the 1b.1 payload its two FILE entries', () => {
    expect(Object.fromEntries(indexOf(PAYLOAD).files)).toStrictEqual({
      [A]: {
        id: 'file:src/a.py',
        path: A,
        language: null,
        status: 'ready',
        error_reason: null,
        stale_reason: null,
        syntax_error: null,
        unextracted: null,
        version: 3,
        loc: null,
        revision_id: 'R1',
      },
      [B]: {
        id: 'file:src/b.ts',
        path: B,
        language: null,
        status: null,
        error_reason: null,
        stale_reason: null,
        syntax_error: null,
        unextracted: null,
        version: null,
        loc: null,
        revision_id: 'R2',
      },
    });
  });

  it('is empty for a payload with no FILE', () => {
    expect(indexOf({ seq: -1, nodes: [], edges: [] }).files.size).toBe(0);
  });
});

describe('indexOf: parents (part 1b.2)', () => {
  it('maps each declaration to the source of the first DECLARES edge from another declaration', () => {
    expect(Object.fromEntries(indexOf(TREE).parents)).toStrictEqual({
      cls: 'mod',
      m1: 'cls',
      inner: 'm1',
      mem: 'cls',
      m2: 'cls',
      late: 'm1',
    });
  });

  it('gives no entry to a root, a self-declared node, or a node that is not a declaration', () => {
    const parents = indexOf(TREE).parents;
    for (const id of ['mod', 'loop', 'imp', 'p', 'noname']) expect(parents.has(id)).toBe(false);
  });

  it('leaves the declarations as they were: the new maps add no field to a row', () => {
    expect(indexOf(TREE).declarations.map((d) => Object.keys(d).length)).toStrictEqual(
      Array.from({ length: 8 }, () => 12),
    );
  });
});

// Sprint 90e (controller decisions 265, 266): a FILE's error_reason, and the code FILEs that are not
// ready. Expected values from graph-index.ts's doc and 04-schema (node_status: ready, indexing,
// stale, error; FILE.error_reason with status error only), counted by hand.

describe('fileNotReady (sprint 90e)', () => {
  // L5f (decision 328b): a third argument, damaged; false reads as before, true is always not ready.
  it.each([
    ['ready', 'python', false, false],
    ['ready', null, false, false],
    [null, null, false, false],
    ['error', 'python', false, true],
    ['error', null, false, true],
    ['indexing', 'typescript', false, true],
    ['stale', 'python', false, true],
    ['READY', 'python', false, true],
    ['', 'python', false, true],
    ['', null, false, true],
    [null, 'python', false, true],
    [null, '', false, true],
    ['ready', 'python', true, true],
    ['ready', null, true, true],
    [null, null, true, true],
    ['stale', 'python', true, true],
  ] as const)('status %j, language %j, damaged %j: %j', (status, language, damaged, expected) => {
    expect(fileNotReady(status, language, damaged)).toBe(expected);
  });
});

const MIXED: GraphPayload = {
  seq: -1,
  nodes: [
    // Not ready, counted (9):
    {
      id: 'f1',
      type: 'FILE',
      data: { path: 'a.py', language: 'python', status: 'error', error_reason: 'internal: x' },
    },
    { id: 'f3', type: 'FILE', data: { path: 'c.py', language: 'python' } },
    { id: 'f4', type: 'FILE', data: { path: 'd.ts', language: 'typescript', status: 'indexing' } },
    {
      id: 'f5',
      type: 'FILE',
      data: {
        path: 'e.ts',
        language: 'typescript',
        status: 'stale',
        stale_reason: 'file:src/b.py, file:src/c.py',
      },
    },
    // A status that is not a string is none: with a string language, an unparsed FILE.
    { id: 'f8', type: 'FILE', data: { path: 'r.py', language: 'python', status: 7 } },
    // A string status other than ready counts whatever the language.
    { id: 'f9', type: 'FILE', data: { path: 's.py', language: 5, status: 'error' } },
    // Nodes, not paths: one with no path, and a second FILE at a.py.
    { id: 'f12', type: 'FILE', data: { language: 'python', status: 'error' } },
    { id: 'f13', type: 'FILE', data: { path: 'a.py', language: 'python', status: 'error' } },
    { id: 'f14', type: 'FILE', data: { path: 'u.py', language: 'python', status: 'READY' } },
    // Not counted: ready, no code FILE, no data, not a FILE.
    { id: 'f2', type: 'FILE', data: { path: 'b.py', language: 'python', status: 'ready' } },
    { id: 'f6', type: 'FILE', data: { path: 'p.json', language: null } },
    { id: 'f7', type: 'FILE', data: { path: 'q.txt' } },
    { id: 'f10', type: 'FILE', data: { path: 't.py', language: 5 } },
    { id: 'f11', type: 'FILE' },
    // A ready FILE holding an error_reason (no store leaves one): ready, and the reason as held.
    { id: 'f15', type: 'FILE', data: { path: 'v.py', status: 'ready', error_reason: 'old' } },
    // A ready FILE holding a stale_reason (no store leaves one): the reason as held.
    { id: 'f16', type: 'FILE', data: { path: 'w.py', status: 'ready', stale_reason: 'file:old' } },
    {
      id: 'm',
      type: 'MODULE',
      data: { name: 'a', file: 'a.py', language: 'python', status: 'error' },
    },
    { id: 'dir', type: 'DIRECTORY', data: { path: 'src', language: 'python' } },
  ],
  edges: [],
};

describe('indexOf: error_reason and notReadyFiles (sprint 90e)', () => {
  it('counts every FILE node that is not ready, and no other node', () => {
    expect(indexOf(MIXED).notReadyFiles).toBe(9);
  });

  it('counts none in a graph whose FILEs are ready or hold no code', () => {
    expect(indexOf(PAYLOAD).notReadyFiles).toBe(0);
    expect(indexOf({ seq: -1, nodes: [], edges: [] }).notReadyFiles).toBe(0);
  });

  it('counts a FILE the files map drops: the second FILE at one path, stale', () => {
    // TREE: T ready (the entry), odd (no string status or language), T#2 stale, nopath (neither).
    expect(indexOf(TREE).files.get(T)?.status).toBe('ready');
    expect(indexOf(TREE).notReadyFiles).toBe(1);
  });

  it('keeps a FILE entry error_reason when it is a string, else null', () => {
    const files = indexOf(MIXED).files;
    // Sprint 90g: the id is the first FILE node's at a.py, f1, never f13's, and not built from the path.
    expect(files.get('a.py')).toStrictEqual({
      id: 'f1',
      path: 'a.py',
      language: 'python',
      status: 'error',
      error_reason: 'internal: x',
      stale_reason: null,
      syntax_error: null,
      unextracted: null,
      version: null,
      loc: null,
      revision_id: null,
    });
    expect(files.get('s.py')?.error_reason).toBeNull();
    expect(files.get('c.py')?.error_reason).toBeNull();
    expect(files.get('v.py')?.error_reason).toBe('old');
  });

  // Sprint 90h (decision 264; 04-schema FILE.stale_reason, with status stale only).
  it('keeps a FILE entry stale_reason when it is a string, else null', () => {
    const files = indexOf(MIXED).files;
    expect(files.get('e.ts')?.stale_reason).toBe('file:src/b.py, file:src/c.py');
    expect(files.get('w.py')?.stale_reason).toBe('file:old');
    expect(files.get('a.py')?.stale_reason).toBeNull();
    expect(files.get('d.ts')?.stale_reason).toBeNull();
    // Of two FILEs at T, the first's: none, not T#2's.
    expect(indexOf(TREE).files.get(T)?.stale_reason).toBeNull();
  });
});

// L5f (decisions 328b, 328c; R9): FileEntry.syntax_error is data.syntax_error when a string, else null,
// and notReadyFiles counts a FILE holding one as not ready, whatever its status, once.
const DAMAGED: GraphPayload = {
  seq: -1,
  nodes: [
    // Counted (3): a damaged ready FILE, a damaged stale FILE (once, not twice), a plain error FILE.
    {
      id: 'g1',
      type: 'FILE',
      data: { path: 'a.py', language: 'python', status: 'ready', syntax_error: '3:4 error' },
    },
    {
      id: 'g2',
      type: 'FILE',
      data: {
        path: 'b.ts',
        language: 'typescript',
        status: 'stale',
        stale_reason: 'file:a.py',
        syntax_error: '1:7 missing-token',
      },
    },
    { id: 'g3', type: 'FILE', data: { path: 'c.py', language: 'python', status: 'error' } },
    // Not counted: ready, and a syntax_error that is not a string is none.
    { id: 'g4', type: 'FILE', data: { path: 'd.py', language: 'python', status: 'ready' } },
    {
      id: 'g5',
      type: 'FILE',
      data: { path: 'e.py', language: 'python', status: 'ready', syntax_error: 7 },
    },
    {
      id: 'g6',
      type: 'FILE',
      data: { path: 'f.py', language: 'python', status: 'ready', syntax_error: null },
    },
  ],
  edges: [],
};

describe('indexOf: syntax_error (L5f)', () => {
  it('keeps a FILE entry syntax_error when it is a string, else null', () => {
    const files = indexOf(DAMAGED).files;
    expect(
      ['a.py', 'b.ts', 'c.py', 'd.py', 'e.py', 'f.py'].map((path) => files.get(path)),
    ).toMatchObject([
      { syntax_error: '3:4 error' },
      { syntax_error: '1:7 missing-token' },
      { syntax_error: null },
      { syntax_error: null },
      { syntax_error: null },
      { syntax_error: null },
    ]);
  });

  it('counts a damaged FILE as not ready, whatever its status, each FILE once', () => {
    expect(indexOf(DAMAGED).notReadyFiles).toBe(3);
  });
});

// Loop 13 decision 630 (04-schema FILE.unextracted): what the extractor does not read of a language yet. A
// FILE that says so is ready in status and still not whole, so every reader counts it as not ready.
const PARTIAL: GraphPayload = {
  seq: -1,
  nodes: [
    // Counted (3): a ready C# FILE, one also damaged (once), one with no string path.
    {
      id: 'h1',
      type: 'FILE',
      data: { path: 'A.cs', language: 'csharp', status: 'ready', unextracted: ['bases', 'calls'] },
    },
    {
      id: 'h2',
      type: 'FILE',
      data: {
        path: 'B.cs',
        language: 'csharp',
        status: 'ready',
        syntax_error: '1:0 error',
        unextracted: ['calls'],
      },
    },
    { id: 'h3', type: 'FILE', data: { language: 'csharp', status: 'ready', unextracted: ['x'] } },
    // Not counted: no list, or one that lists nothing.
    { id: 'h4', type: 'FILE', data: { path: 'c.py', language: 'python', status: 'ready' } },
    {
      id: 'h5',
      type: 'FILE',
      data: { path: 'd.py', language: 'python', status: 'ready', unextracted: [] },
    },
    {
      id: 'h6',
      type: 'FILE',
      data: { path: 'e.py', language: 'python', status: 'ready', unextracted: null },
    },
  ],
  edges: [],
};

describe('indexOf: unextracted (loop 13 decision 630)', () => {
  it('keeps the list a FILE holds, else null', () => {
    const files = indexOf(PARTIAL).files;
    expect(
      ['A.cs', 'B.cs', 'c.py', 'd.py', 'e.py'].map((path) => files.get(path)?.unextracted),
    ).toEqual([['bases', 'calls'], ['calls'], null, null, null]);
  });

  it('counts such a FILE as not ready, once', () => {
    expect(indexOf(PARTIAL).notReadyFiles).toBe(3);
  });

  it.each([
    ['ready', null, null, false],
    ['ready', null, ['calls'], true],
    ['ready', '1:0 error', null, true],
    ['stale', null, null, true],
  ] as const)(
    'entryNotReady: status %s, syntax_error %s, unextracted %j: %s',
    (status, syntax_error, unextracted, expected) => {
      expect(entryNotReady({ status, language: 'csharp', syntax_error, unextracted })).toBe(
        expected,
      );
    },
  );
});
