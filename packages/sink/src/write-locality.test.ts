// The regression check for BMO-153 (controller decision 167): a replace-file or delete-file visits
// the written file's slice of the graph, never the whole graph. Through GraphCell, the seam between
// the store half and its graph, it counts every call a write makes into the graph, every array or
// Set it hands the graph, and every element of every array or payload the graph hands back. The same
// writes must count the same whether the graph also holds 2 unrelated files or 60. The quadratic
// store read every node and edge on every write, so its count grew with the graph.

import type { GraphPayload, WorkspacePath } from '@cpg/model';
import { isWorkspacePath } from '@cpg/model';
import type { EdgeRow, NodeRow, WriteOp, WriteReceipt } from '@cpg/store';
import { storeErrorCode } from '@cpg/store';
import { describe, expect, it } from 'vitest';
import { createIndexedGraph, type IndexedGraph } from './indexed-graph';
import { createStoreHalf, type GraphCell, type StoreHalf } from './memory-graph-store';

function wp(s: string): WorkspacePath {
  if (!isWorkspacePath(s)) throw new Error(`not a WorkspacePath: ${s}`);
  return s;
}
const REV1 = 'c1'.repeat(32);
const REV2 = 'c2'.repeat(32);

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
): Replace => ({ kind: 'replace-file', file: wp(file), seq, revision_id: rev, nodes, edges });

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

/** The counts and outcomes of the measured writes on a graph that also holds `unrelated` files. */
async function measure(
  unrelated: number,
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
  graph = createIndexedGraph({
    seq: plain.seq,
    nodes: plain.nodes.map((node) => watched(node, tally)),
    edges: plain.edges.map((held) => watched(held, tally)),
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
});
