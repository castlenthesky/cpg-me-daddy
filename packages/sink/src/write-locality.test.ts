// The regression check for BMO-153 (controller decision 167): a replace-file or delete-file visits
// the written file's slice of the graph, never the whole graph. Through GraphCell, the seam between
// the store half and its graph, it counts every call a write makes into the graph, every array or
// Set it hands the graph, and every element of every array or payload the graph hands back. The same
// writes must count the same whether the graph also holds 2 unrelated files or 60. The quadratic
// store read every node and edge on every write, so its count grew with the graph.

import type { GraphDelta, GraphPayload, WorkspacePath } from '@cpg/model';
import { isWorkspacePath } from '@cpg/model';
import type { EdgeRow, NodeRow, WriteOp, WriteReceipt } from '@cpg/store';
import { storeErrorCode } from '@cpg/store';
import { describe, expect, it } from 'vitest';
import type { DeliverableDelta } from './contract';
import { classifyFailure, makeDelta } from './delta';
import { createIndexedGraph, type IndexedGraph } from './indexed-graph';
import { createStoreHalf, type GraphCell, type StoreHalf } from './memory-graph-store';
import { createSinkHalf } from './memory-store';

function wp(s: string): WorkspacePath {
  if (!isWorkspacePath(s)) throw new Error(`not a WorkspacePath: ${s}`);
  return s;
}
const REV1 = 'c1'.repeat(32);
const REV2 = 'c2'.repeat(32);
// C-STORE INV-30 (BMO-186): the extraction build every replace-file here carries.
const BUILD = 'build-1';

interface Tally {
  on: boolean;
  n: number;
}

function isPayload(value: unknown): value is GraphPayload {
  return typeof value === 'object' && value !== null && 'nodes' in value && 'edges' in value;
}
function sizeOf(value: unknown): number {
  if (Array.isArray(value)) return value.length;
  if (value instanceof Set) return value.size;
  if (isPayload(value)) return value.nodes.length + value.edges.length;
  return 0;
}

function counted(graph: IndexedGraph, tally: Tally): IndexedGraph {
  return new Proxy(graph, {
    get(target, key) {
      tally.n += 1;
      const value: unknown = Reflect.get(target, key);
      if (typeof value !== 'function') return value;
      return (...args: unknown[]): unknown => {
        for (const arg of args) tally.n += sizeOf(arg);
        const result: unknown = Reflect.apply(value, target, args);
        tally.n += sizeOf(result);
        return result;
      };
    },
    set(target, key, value) {
      tally.n += 1;
      return Reflect.set(target, key, value);
    },
  });
}

const fileRow = (path: string): NodeRow => ({
  label: 'FILE',
  key: path,
  properties: { path, name: path, language: 'python', content_hash: REV1, revision_id: REV1 },
});
const owned = (label: 'MODULE' | 'METHOD' | 'CALL', file: string, part: string): NodeRow => ({
  label,
  key: `file:${file}:${label}:${part}`,
  properties: { file, revision_id: REV1, name: part },
});
const symbol = (fqn: string): NodeRow => ({
  label: 'SYMBOL',
  key: fqn,
  properties: { fqn, kind: 'function' },
});
const edge = (type: EdgeRow['type'], from: NodeRow, to: NodeRow): EdgeRow => ({
  type,
  fromLabel: from.label,
  fromKey: from.key,
  toLabel: to.label,
  toKey: to.key,
  properties: {},
});
type Replace = Extract<WriteOp, { kind: 'replace-file' }>;
const replace = (
  file: string,
  seq: number,
  rev: string,
  nodes: NodeRow[],
  edges: EdgeRow[],
): Replace => ({
  kind: 'replace-file',
  file: wp(file),
  seq,
  revision_id: rev,
  build: BUILD,
  nodes,
  edges,
});

/** A file with a MODULE, a METHOD and the METHOD's SYMBOL: no edge leaves it. */
function loneFile(file: string, seq: number): Replace {
  const mod = owned('MODULE', file, '$root');
  const method = owned('METHOD', file, 'f');
  const sym = symbol(`\`${file}\`/f().`);
  return replace(
    file,
    seq,
    REV1,
    [mod, method, sym],
    [
      edge('DECLARES', mod, method),
      edge('DEFINES', method, sym),
      edge('SOURCE_FILE', mod, fileRow(file)),
    ],
  );
}

const X_MOD = owned('MODULE', 'x.py', '$root');
const X_F = owned('METHOD', 'x.py', 'f');
const X_G = owned('METHOD', 'x.py', 'g');
const S_XF = symbol('`x.py`/f().');
const S_XG = symbol('`x.py`/g().');
const S_XH = symbol('`x.py`/h().');
const Y_MOD = owned('MODULE', 'y.py', '$root');
const Y_CALL = owned('CALL', 'y.py', '$root:0');
const S_Y = symbol('`y.py`/');
const alias = (from: NodeRow, to: NodeRow, via: string): EdgeRow => ({
  ...edge('ALIAS_OF', from, to),
  properties: { via },
});
/**
 * x.py at REV1 defines f and g, g's SYMBOL aliases h (which only that alias reaches), and f's SYMBOL
 * aliases y.py's module SYMBOL. At REV2 it defines f alone and writes f's alias again: the alias
 * starts outside the file's subgraph and merges onto the held one, and the sweep takes g's SYMBOL
 * and, through its alias, h's.
 */
const writeX = (seq: number, rev: string): Replace =>
  rev === REV1
    ? replace(
        'x.py',
        seq,
        rev,
        [X_MOD, X_F, X_G, S_XF, S_XG, S_XH],
        [
          edge('DECLARES', X_MOD, X_F),
          edge('DECLARES', X_MOD, X_G),
          edge('DEFINES', X_F, S_XF),
          edge('DEFINES', X_G, S_XG),
          alias(S_XG, S_XH, 'a'),
          alias(S_XF, S_Y, 'a'),
        ],
      )
    : replace(
        'x.py',
        seq,
        rev,
        [X_MOD, X_F, S_XF],
        [edge('DECLARES', X_MOD, X_F), edge('DEFINES', X_F, S_XF), alias(S_XF, S_Y, 'b')],
      );
/** y.py calls x.py's f through its SYMBOL. */
const Y_OP = replace(
  'y.py',
  1,
  REV1,
  [Y_MOD, Y_CALL, S_Y, S_XF],
  [edge('DEFINES', Y_MOD, S_Y), edge('IN_SCOPE', Y_CALL, Y_MOD), edge('CALLS', Y_CALL, S_XF)],
);
const DANGLING = replace(
  'x.py',
  1002,
  REV1,
  [X_MOD],
  [edge('DEFINES', X_MOD, symbol('`z.py`/no().'))],
);

async function outcome(store: StoreHalf, op: WriteOp): Promise<WriteReceipt | string> {
  try {
    return await store.write(op);
  } catch (error) {
    return storeErrorCode(error) ?? 'not a StoreError';
  }
}

/**
 * A held node or edge whose every field read counts while the tally is on: a write that scans the
 * graph's own nodes or edges, inside the IndexedGraph or out, reads fields of the unrelated ones.
 */
function watched<T extends object>(value: T, tally: Tally): T {
  return new Proxy(value, {
    get(target, key) {
      if (tally.on) tally.n += 1;
      return Reflect.get(target, key);
    },
  });
}

/**
 * The counts and outcomes of the measured writes on a graph that also holds `unrelated` files. With
 * `holdY` (BMO-158 round two, review 2.2), each unrelated file's MODULE also CALLS S_Y, which the
 * last delete-file's sweep reaches: a sweep that read S_Y's edges in would count each of them.
 */
async function measure(
  unrelated: number,
  holdY = false,
): Promise<{ counts: number[]; outcomes: (WriteReceipt | string)[]; size: number }> {
  let graph = createIndexedGraph();
  const tally: Tally = { on: false, n: 0 };
  const cell: GraphCell = {
    get: () => (tally.on ? counted(graph, tally) : graph),
    set: (next) => {
      graph = next;
    },
  };
  const store = createStoreHalf(cell, () => 0);
  await store.open();
  const others = Array.from({ length: unrelated }, (_, i) => `u${String(i)}.py`);
  await store.write({
    kind: 'merge-filesystem',
    directories: [],
    files: ['x.py', 'y.py', ...others].map(fileRow),
    links: [],
    moves: [],
    removals: [],
  });
  for (const file of others) {
    // oxlint-disable-next-line no-await-in-loop
    await store.write(loneFile(file, store.nextWriteSeq()));
  }
  await store.write(Y_OP);
  await store.write(writeX(store.nextWriteSeq(), REV1));
  const plain = graph.payload();
  const holders = holdY
    ? others.map((file) => ({
        source: owned('MODULE', file, '$root').key,
        target: S_Y.key,
        type: 'CALLS',
      }))
    : [];
  graph = createIndexedGraph({
    seq: plain.seq,
    nodes: plain.nodes.map((node) => watched(node, tally)),
    edges: [...plain.edges, ...holders].map((held) => watched(held, tally)),
  });

  const measured: WriteOp[] = [
    writeX(1000, REV2),
    writeX(1001, REV2),
    writeX(1001, REV1),
    DANGLING,
    { kind: 'delete-file', file: wp('y.py'), seq: 1003 },
    { kind: 'delete-file', file: wp('x.py'), seq: 1004 },
  ];
  const counts: number[] = [];
  const outcomes: (WriteReceipt | string)[] = [];
  for (const op of measured) {
    tally.on = true;
    tally.n = 0;
    // oxlint-disable-next-line no-await-in-loop
    outcomes.push(await outcome(store, op));
    tally.on = false;
    counts.push(tally.n);
  }
  return { counts, outcomes, size: (await store.stats()).nodeCount };
}

const STALE = 2;
const applied = (nodesDeleted: number, removed: readonly NodeRow[] = []): WriteReceipt => ({
  applied: true,
  nodesWritten: 0,
  edgesWritten: 0,
  nodesDeleted,
  statementCount: 1,
  durationMs: 0,
  ...(removed.length > 0 ? { removedSymbolIds: removed.map((sym) => sym.key) } : {}),
});

describe('a code-tier write visits its own slice, whatever the graph holds (BMO-153)', () => {
  it('counts the same with 2 unrelated files as with 60', async () => {
    const small = await measure(2);
    const large = await measure(60);
    // Anti-vacuity: the graphs differ in size, every write but the stale one reached the graph (a
    // stale-seq is answered from the file's record), and the writes took each path: applied with an
    // identity edge merged in place and a sweep that follows an alias, revision-unchanged, stale-seq,
    // rejected, and two delete-files, the second of them sweeping through an alias.
    expect(large.size - small.size).toBe(58 * 4);
    expect(small.counts.filter((count, at) => at !== STALE && count === 0)).toEqual([]);
    expect(small.outcomes).toEqual([
      { ...applied(5, [S_XG, S_XH]), nodesWritten: 3, edgesWritten: 3 },
      expect.objectContaining({
        applied: false,
        notApplied: { reason: 'revision-unchanged', revision_id: REV2 },
      }),
      expect.objectContaining({
        applied: false,
        notApplied: { reason: 'stale-seq', current: 1001 },
      }),
      'WRITE_SHAPE_VIOLATION',
      applied(2),
      applied(4, [S_XF, S_Y]),
    ]);
    expect(large.outcomes).toEqual(small.outcomes);
    expect(large.counts).toEqual(small.counts);
  });

  // BMO-158 round two (review 2.2): the sweep reads a SYMBOL's in-degree, never its edges in, so the
  // edges into S_Y from 2 or from 60 unrelated files cost it the same.
  it('the sweep counts the same when 2 or 60 unrelated files hold a SYMBOL it reaches (BMO-158)', async () => {
    const small = await measure(2, true);
    const large = await measure(60, true);
    // Anti-vacuity: the unrelated files' CALLS hold S_Y, so the last delete-file sweeps S_XF alone.
    expect(small.outcomes.at(-1)).toEqual(applied(3, [S_XF]));
    expect(large.outcomes).toEqual(small.outcomes);
    expect(large.counts).toEqual(small.counts);
  });
});

// ── BMO-153 part 2 (controller decision 169) ──
// merge-filesystem, the GraphSink half's onDelta and readFile visit their own slice too. Both
// halves share one GraphCell (createStoreHalf, createSinkHalf), counted as above. The unrelated
// files sit under the root DIRECTORY with a HAS_ENTRY each, so a link check that scanned the root's
// out-edges, a removal that scanned the entries, or a delta that built the set of every id, would
// count more with 60 than with 2.

type MergeFs = Extract<WriteOp, { kind: 'merge-filesystem' }>;
type SinkHalf = ReturnType<typeof createSinkHalf>;
const fsOp = (parts: Partial<MergeFs>): MergeFs => ({
  kind: 'merge-filesystem',
  directories: [],
  files: [],
  links: [],
  moves: [],
  removals: [],
  ...parts,
});
const dirRow = (path: string): NodeRow => ({
  label: 'DIRECTORY',
  key: path,
  properties: { path, name: path },
});
const hasEntry = (from: NodeRow, to: NodeRow): EdgeRow => edge('HAS_ENTRY', from, to);
const ROOT = dirRow('.');
const PKG = dirRow('pkg');
const SUB = dirRow('pkg/sub');
const X_FILE = fileRow('x.py');
const Y_FILE = fileRow('y.py');
const Z_FILE = fileRow('pkg/z.py');
const W_FILE = fileRow('pkg/sub/w.py');
const NEW_FILE = fileRow('new.py');
// Round two (review 2): a file every unrelated file's MODULE imports, in a directory of its own,
// so a link onto it is cheap only from the source's side.
const HUB_DIR = dirRow('hub');
const HUB = fileRow('hub/h.py');
const HUB_ID = 'file:hub/h.py';

/** `graph`, refusing to hand out its whole payload (round two, review 1). */
function withoutPayload(graph: IndexedGraph): IndexedGraph {
  return new Proxy(graph, {
    get(target, key) {
      if (key === 'payload') throw new Error('read the whole payload');
      return Reflect.get(target, key);
    },
  });
}

function codeDelta(seq: number, parts: Partial<GraphDelta>): DeliverableDelta {
  const delta = makeDelta({
    seq,
    file: wp('x.py'),
    revision_id: REV2,
    producer: 'code',
    addedNodes: [],
    addedEdges: [],
    removedNodeIds: [],
    ...parts,
  });
  if (delta === undefined) throw new Error('test bug: an empty delta');
  return delta;
}

async function delivered(sink: SinkHalf, delta: DeliverableDelta): Promise<string> {
  try {
    await sink.onDelta(delta, { seq: delta.seq, cause: 'live' });
    return 'delivered';
  } catch (error) {
    return `${classifyFailure(error)}: ${error instanceof Error ? error.message : String(error)}`;
  }
}

async function read(store: StoreHalf, file: string): Promise<{ nodes: number; edges: number }> {
  const { nodes, edges } = await store.readFile(wp(file));
  return { nodes: nodes.length, edges: edges.length };
}

type Measured = (store: StoreHalf, sink: SinkHalf) => Promise<unknown>;
const MEASURED: readonly Measured[] = [
  async (store) => read(store, 'x.py'),
  async (store) => read(store, 'pkg/z.py'),
  // A re-merged file and a new one; a link a kept edge already has, and a new one.
  async (store) =>
    outcome(
      store,
      fsOp({
        files: [{ ...X_FILE, properties: { ...X_FILE.properties, size: 9 } }, NEW_FILE],
        links: [hasEntry(ROOT, X_FILE), hasEntry(ROOT, NEW_FILE)],
      }),
    ),
  // Round two (review 2): a held link onto a file with many in-edges, from a small directory.
  async (store) => outcome(store, fsOp({ files: [HUB], links: [hasEntry(HUB_DIR, HUB)] })),
  async (store) => outcome(store, fsOp({ removals: [wp('y.py')] })),
  async (store) => outcome(store, fsOp({ removals: [wp('pkg')] })),
  async (store) =>
    outcome(store, fsOp({ files: [NEW_FILE], links: [hasEntry(ROOT, fileRow('ghost.py'))] })),
  // x.py's g goes and comes back at the end, its FILE merges the code tier's half, an edge joins.
  async (_store, sink) =>
    delivered(
      sink,
      codeDelta(0, {
        removedNodeIds: [X_G.key],
        addedNodes: [
          { id: X_G.key, type: 'METHOD', data: { file: 'x.py', name: 'g2' } },
          { id: 'file:x.py', type: 'FILE', data: { path: 'x.py', interface_hash: REV2 } },
        ],
        addedEdges: [{ source: X_MOD.key, target: X_G.key, type: 'DECLARES' }],
      }),
    ),
  async (_store, sink) =>
    delivered(sink, codeDelta(1, { addedNodes: [{ id: X_F.key, type: 'METHOD', data: {} }] })),
  async (_store, sink) =>
    delivered(
      sink,
      codeDelta(1, { addedEdges: [{ source: X_MOD.key, target: 'ghost', type: 'CALLS' }] }),
    ),
  async (_store, sink) => delivered(sink, codeDelta(3, { removedNodeIds: [X_F.key] })),
  async (_store, sink) => delivered(sink, codeDelta(0, { removedNodeIds: [X_F.key] })),
  async (store) => read(store, 'x.py'),
];

/** The counts and outcomes of MEASURED on a graph that also holds `unrelated` files. */
async function measureMore(unrelated: number): Promise<{
  counts: number[];
  outcomes: unknown[];
  size: number;
  rootEntries: number;
  hubEntries: number;
}> {
  let graph = createIndexedGraph();
  const tally: Tally = { on: false, n: 0 };
  const cell: GraphCell = {
    get: () => (tally.on ? counted(withoutPayload(graph), tally) : graph),
    set: (next) => {
      graph = next;
    },
  };
  const store = createStoreHalf(cell, () => 0);
  const sink = createSinkHalf(cell, 'memory');
  await store.open();
  const others = Array.from({ length: unrelated }, (_, i) => fileRow(`u${String(i)}.py`));
  await store.write(
    fsOp({
      directories: [ROOT, PKG, SUB, HUB_DIR],
      files: [X_FILE, Y_FILE, Z_FILE, W_FILE, HUB, ...others],
      links: [
        hasEntry(ROOT, X_FILE),
        hasEntry(ROOT, Y_FILE),
        hasEntry(ROOT, PKG),
        hasEntry(PKG, Z_FILE),
        hasEntry(PKG, SUB),
        hasEntry(SUB, W_FILE),
        hasEntry(ROOT, HUB_DIR),
        hasEntry(HUB_DIR, HUB),
        ...others.map((other) => hasEntry(ROOT, other)),
      ],
    }),
  );
  for (const other of others) {
    // oxlint-disable-next-line no-await-in-loop
    await store.write(loneFile(other.key, store.nextWriteSeq()));
  }
  await store.write(loneFile('pkg/z.py', store.nextWriteSeq()));
  await store.write(Y_OP);
  await store.write(writeX(store.nextWriteSeq(), REV1));
  const plain = graph.payload();
  const imports = others.map((other) => ({
    source: owned('MODULE', other.key, '$root').key,
    target: HUB_ID,
    type: 'IMPORTS',
  }));
  const edges = [...plain.edges, ...imports];
  const rootEntries = edges.filter((held) => held.source === 'dir:.').length;
  const hubEntries = edges.filter((held) => held.target === HUB_ID).length;
  graph = createIndexedGraph({
    seq: plain.seq,
    nodes: plain.nodes.map((node) => watched(node, tally)),
    edges: edges.map((held) => watched(held, tally)),
  });

  const counts: number[] = [];
  const outcomes: unknown[] = [];
  for (const step of MEASURED) {
    tally.on = true;
    tally.n = 0;
    // oxlint-disable-next-line no-await-in-loop
    outcomes.push(await step(store, sink));
    tally.on = false;
    counts.push(tally.n);
  }
  return { counts, outcomes, size: (await store.stats()).nodeCount, rootEntries, hubEntries };
}

const merged = (over: Partial<WriteReceipt>): WriteReceipt => ({ ...applied(0), ...over });

describe('merge-filesystem, onDelta and readFile visit their own slice (BMO-153 part 2)', () => {
  it('count the same with 2 unrelated files as with 60', async () => {
    const small = await measureMore(2);
    const large = await measureMore(60);
    // Anti-vacuity: the graphs differ in size and in the root's out-edges, every step reached the
    // graph, and the steps took each path: two reads, a merge with a held and a new link, a file
    // and a directory removal, a refused merge, a delta applied, refused as malformed twice,
    // refused out of order, and answered as already applied, then the read it changed.
    expect([
      large.size - small.size,
      large.rootEntries - small.rootEntries,
      large.hubEntries - small.hubEntries,
    ]).toEqual([58 * 4, 58, 58]);
    expect(small.counts.filter((count) => count === 0)).toEqual([]);
    expect(small.outcomes).toEqual([
      { nodes: 4, edges: 4 },
      { nodes: 3, edges: 3 },
      merged({ nodesWritten: 2, edgesWritten: 2 }),
      merged({ nodesWritten: 1, edgesWritten: 1 }),
      merged({ nodesDeleted: 1 }),
      merged({ nodesDeleted: 4 }),
      'WRITE_SHAPE_VIOLATION',
      'delivered',
      `malformed: delta malformed (readd-without-removal:${X_F.key})`,
      `malformed: dangling edge ${X_MOD.key} -> ghost (type=CALLS)`,
      'out-of-order: expected seq 1, got 3',
      'delivered',
      { nodes: 4, edges: 3 },
    ]);
    expect(large.outcomes).toEqual(small.outcomes);
    expect(large.counts).toEqual(small.counts);
  });
});

/**
 * Round two (review 1): fileStates on a graph that also holds `unrelated` SYMBOLs and TAGs no file
 * owns, counted; and nodeKeys, staleNodes and readFile on it, refusing the whole payload.
 */
async function measureReads(unrelated: number): Promise<{ count: number; reads: unknown[] }> {
  let graph = createIndexedGraph();
  const tally: Tally = { on: false, n: 0 };
  const cell: GraphCell = {
    get: () => (tally.on ? counted(withoutPayload(graph), tally) : graph),
    set: (next) => {
      graph = next;
    },
  };
  const store = createStoreHalf(cell, () => 0);
  await store.open();
  await store.write(
    fsOp({
      directories: [ROOT],
      files: [X_FILE, Y_FILE],
      links: [hasEntry(ROOT, X_FILE), hasEntry(ROOT, Y_FILE)],
    }),
  );
  await store.write(Y_OP);
  await store.write(writeX(store.nextWriteSeq(), REV1));
  const plain = graph.payload();
  const loose = Array.from({ length: unrelated }, (_, i) => [
    { id: `\`ext\`/s${String(i)}().`, type: 'SYMBOL', data: { kind: 'function' } },
    { id: `tag${String(i)}`, type: 'TAG', data: { name: `tag${String(i)}` } },
  ]).flat();
  graph = createIndexedGraph({
    seq: plain.seq,
    nodes: [...plain.nodes, ...loose].map((node) => watched(node, tally)),
    edges: plain.edges.map((held) => watched(held, tally)),
  });
  tally.on = true;
  tally.n = 0;
  const states = await store.fileStates();
  const count = tally.n;
  const reads = [
    states,
    await store.nodeKeys('FILE'),
    await store.staleNodes(),
    (await store.readFile(wp('x.py'))).nodes.length,
  ];
  tally.on = false;
  return { count, reads };
}

describe('the reads read the index (BMO-153 part 2, round two)', () => {
  it('fileStates counts the same with 2 or 60 SYMBOLs and TAGs no file owns, and no read takes the payload', async () => {
    const small = await measureReads(2);
    const large = await measureReads(60);
    expect(small.reads).toEqual([
      [
        { file: 'x.py', seq: 2, revision_id: REV1, nodeCount: 3 },
        { file: 'y.py', seq: 1, revision_id: REV1, nodeCount: 2 },
      ],
      ['x.py', 'y.py'],
      [],
      4,
    ]);
    expect(large.reads).toEqual(small.reads);
    expect(large.count).toBe(small.count);
    expect(small.count).toBeGreaterThan(0);
  });
});
