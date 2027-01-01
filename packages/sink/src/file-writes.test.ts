// MemoryStore's code-tier writes, replace-file and delete-file, from C-STORE INV-3, INV-8, INV-10..14,
// INV-20, INV-25, DQ-01, C-MODEL I-15 and controller decisions 97 and 98, and the owner decision of
// 2026-11-29 (BMO-147, superseding decision 104: a write removes every SYMBOL it leaves with no
// incoming edge; the readings are named in file-writes.ts). Rows are written by hand the way
// toWriteOp writes them.

import type { EdgeType, GraphEdge, GraphNode, NodeLabel, WorkspacePath } from '@cpg/model';
import { isWorkspacePath, makeNodeId } from '@cpg/model';
import type { EdgeRow, NodeRow, Properties, WriteOp } from '@cpg/store';
import { storeErrorCode, toWriteOp } from '@cpg/store';
import { describe, expect, it } from 'vitest';
import { makeDelta } from './delta';
import { sweepOrphanSymbols } from './file-writes';
import { createIndexedGraph } from './indexed-graph';
import type { MemoryStore } from './memory-store';
import { createMemoryStore } from './memory-store';

function wp(s: string): WorkspacePath {
  if (!isWorkspacePath(s)) throw new Error(`not a WorkspacePath: ${s}`);
  return s;
}
const base = (p: string): string => p.slice(p.lastIndexOf('/') + 1);
const REV_A = 'a1'.repeat(32);
const REV_A2 = 'a2'.repeat(32);
const REV_B = 'b1'.repeat(32);
const RANGE = '1:0-3:0';
// C-STORE INV-30 (BMO-186): the extraction build every replace-file here carries; an applied one
// sets FILE.extract_build to it.
const BUILD = 'build-1';

// ── the filesystem tier ──
const dirRow = (path: string): NodeRow => ({
  label: 'DIRECTORY',
  key: path,
  properties: { path, name: base(path), status: 'ready' },
});
const fsFile = (path: string, rev: string): NodeRow => ({
  label: 'FILE',
  key: path,
  properties: { path, name: base(path), language: 'python', content_hash: rev, revision_id: rev },
});
const fsLink = (from: string, toLabel: NodeLabel, to: string): EdgeRow => ({
  type: 'HAS_ENTRY',
  fromLabel: 'DIRECTORY',
  fromKey: from,
  toLabel,
  toKey: to,
  properties: {},
});
const mergeFiles = (files: readonly NodeRow[], removals: readonly string[] = []): WriteOp => ({
  kind: 'merge-filesystem',
  directories: [],
  files,
  links: [],
  moves: [],
  removals: removals.map(wp),
});
const TREE: WriteOp = {
  kind: 'merge-filesystem',
  directories: [dirRow('.'), dirRow('pkg')],
  files: [fsFile('a.py', REV_A), fsFile('pkg/b.py', REV_B)],
  links: [
    fsLink('.', 'DIRECTORY', 'pkg'),
    fsLink('.', 'FILE', 'a.py'),
    fsLink('pkg', 'FILE', 'pkg/b.py'),
  ],
  moves: [],
  removals: [],
};

// ── the code tier ──
const code = (label: NodeLabel, id: string, file: string, rev: string, name: string): NodeRow => ({
  label,
  key: id,
  properties: { name, file, revision_id: rev, range: RANGE },
});
const sym = (fqn: string, kind: string): NodeRow => ({
  label: 'SYMBOL',
  key: fqn,
  properties: { fqn, language: 'python', kind },
});
const codeHalf = (path: string, properties: Properties): NodeRow => ({
  label: 'FILE',
  key: path,
  properties,
});
const e = (
  type: EdgeType,
  [fromLabel, fromKey]: readonly [NodeLabel, string],
  [toLabel, toKey]: readonly [NodeLabel, string],
  properties: Properties = {},
): EdgeRow => ({ type, fromLabel, fromKey, toLabel, toKey, properties });
type ReplaceOp = Extract<WriteOp, { kind: 'replace-file' }>;
/** An IMPORT of a.py with any list of names. */
const listRow = (rev: string, imported: readonly unknown[]): NodeRow => {
  const properties = { file: 'a.py', revision_id: rev, range: RANGE };
  return {
    label: 'IMPORT',
    key: 'file:a.py:IMPORT:$root:0',
    properties: Object.assign(properties, { imported_names: imported }),
  };
};
const replace = (
  file: string,
  seq: number,
  rev: string,
  nodes: readonly NodeRow[],
  edges: readonly EdgeRow[] = [],
  build: string = BUILD,
): ReplaceOp => ({
  kind: 'replace-file',
  file: wp(file),
  seq,
  revision_id: rev,
  build,
  nodes,
  edges,
});
const del = (file: string, seq: number): WriteOp => ({ kind: 'delete-file', file: wp(file), seq });

const A_MOD = 'file:a.py:MODULE:$root';
const A_F = 'file:a.py:METHOD:f';
const A_G = 'file:a.py:METHOD:g';
const S_A = '`a.py`/';
const S_F = '`a.py`/f().';
const S_G = '`a.py`/g().';
const B_MOD = 'file:pkg/b.py:MODULE:$root';
const B_CALL = 'file:pkg/b.py:CALL:$root:0';
const S_B = '`pkg/b.py`/';
const S_H = '`pkg/b.py`/h().';
const MOD = (key: string): readonly [NodeLabel, string] => ['MODULE', key];
const METHOD = (key: string): readonly [NodeLabel, string] => ['METHOD', key];
const SYM = (key: string): readonly [NodeLabel, string] => ['SYMBOL', key];
const FILE = (key: string): readonly [NodeLabel, string] => ['FILE', key];
const CALL = (key: string): readonly [NodeLabel, string] => ['CALL', key];

const aCode = (rev: string): NodeRow[] => [
  code('MODULE', A_MOD, 'a.py', rev, 'a'),
  code('METHOD', A_F, 'a.py', rev, 'f'),
  sym(S_A, 'module'),
  sym(S_F, 'function'),
];
const A_FILE_ROW = codeHalf('a.py', { interface_hash: 'i1', loc: 3 });
const aRows = (rev: string): NodeRow[] => [...aCode(rev), A_FILE_ROW];
const A_DECLARES = e('DECLARES', MOD(A_MOD), METHOD(A_F));
const A_EDGES: readonly EdgeRow[] = [
  A_DECLARES,
  e('DEFINES', MOD(A_MOD), SYM(S_A)),
  e('DEFINES', METHOD(A_F), SYM(S_F)),
  e('SOURCE_FILE', MOD(A_MOD), FILE('a.py')),
];
const writeA = (seq: number, rev = REV_A): WriteOp =>
  replace('a.py', seq, rev, aRows(rev), A_EDGES);
// b.py calls a.py's f through its SYMBOL: the only cross-file shape (L-03).
const writeB = (seq: number): WriteOp =>
  replace(
    'pkg/b.py',
    seq,
    REV_B,
    [
      code('MODULE', B_MOD, 'pkg/b.py', REV_B, 'b'),
      code('CALL', B_CALL, 'pkg/b.py', REV_B, 'f'),
      sym(S_B, 'module'),
      codeHalf('pkg/b.py', { interface_hash: 'i2', loc: 1 }),
    ],
    [
      e('DEFINES', MOD(B_MOD), SYM(S_B)),
      e('IN_SCOPE', CALL(B_CALL), MOD(B_MOD)),
      e('CALLS', CALL(B_CALL), SYM(S_F), { status: 'resolved' }),
      e('SOURCE_FILE', MOD(B_MOD), FILE('pkg/b.py')),
    ],
  );

// ── the rejection table (seeded: a.py and pkg/b.py at seq 1; each op is a.py at seq 2) ──
const W = 'WRITE_SHAPE_VIOLATION';
const O = 'OWNERSHIP_VIOLATION';
const aOp = (nodes: readonly NodeRow[], edges: readonly EdgeRow[] = A_EDGES): WriteOp =>
  replace('a.py', 2, REV_A2, nodes, edges);
// Each identity and FILE value differs from the seeded one, so a merge that touched the graph
// before refusing would show.
const CODE2 = [
  code('MODULE', A_MOD, 'a.py', REV_A2, 'a'),
  code('METHOD', A_F, 'a.py', REV_A2, 'f'),
  sym(S_A, 'namespace'),
  sym(S_F, 'method'),
];
const ROWS2 = [...CODE2, codeHalf('a.py', { interface_hash: 'i9', loc: 30 })];
const NO_F = ROWS2.filter((row) => row.key !== A_F);
const plus = (...more: readonly NodeRow[]): WriteOp => aOp([...ROWS2, ...more]);
const plusEdge = (edge: EdgeRow): WriteOp => aOp(ROWS2, [...A_EDGES, edge]);
const ODD = code('METHOD', 'file:a.py:METHOD:z', 'a.py', REV_A2, 'z');
const oddWith = (over: Partial<NodeRow>): WriteOp => plus({ ...ODD, ...over });
const fileHalf = (properties: Properties): WriteOp => aOp([...CODE2, codeHalf('a.py', properties)]);
/** An op naming a path that is not a WorkspacePath. */
const forged = (op: WriteOp, file: string): WriteOp => Object.assign(structuredClone(op), { file });
/** A row whose label is outside the schema; `Object.assign` keeps the NodeRow type. */
const relabel = (row: NodeRow, label: string): NodeRow =>
  Object.assign(structuredClone(row), { label });
const BOGUS_EDGE: EdgeRow = Object.assign(structuredClone(A_DECLARES), { type: 'BOGUS' });
const alias = (properties: Properties): EdgeRow => e('ALIAS_OF', SYM(S_A), SYM(S_B), properties);

async function opened(): Promise<MemoryStore> {
  const store = createMemoryStore({ now: () => 7 });
  await store.open();
  return store;
}
/** TREE, then a.py at seq 1, then pkg/b.py at seq 1. */
async function seeded(): Promise<MemoryStore> {
  const store = await opened();
  await store.write(TREE);
  await store.write(writeA(1));
  await store.write(writeB(1));
  return store;
}
async function rejection(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return 'resolved';
  } catch (error) {
    return storeErrorCode(error) ?? 'not a StoreError';
  }
}
async function everything(store: MemoryStore): Promise<unknown> {
  return {
    graph: await store.readAll(),
    files: await store.fileStates(),
    audit: store.auditLog(),
  };
}
const order = (a: string, b: string): number => Number(a > b) - Number(a < b);
const byKey = (rows: readonly NodeRow[]): NodeRow[] => rows.toSorted((x, y) => order(x.key, y.key));
const edgeLine = (r: EdgeRow): string => `${r.type} ${r.fromKey} -> ${r.toKey}`;
const edgeLines = (rows: readonly EdgeRow[]): string[] => rows.map(edgeLine).toSorted(order);
const receipt = (nodesWritten: number, edgesWritten: number, nodesDeleted: number) => ({
  nodesWritten,
  edgesWritten,
  nodesDeleted,
  statementCount: 1,
  durationMs: 0,
});
const applied = (nodes: number, edges: number, deleted: number) => ({
  applied: true,
  ...receipt(nodes, edges, deleted),
});
const notApplied = (reason: unknown) => ({
  applied: false,
  notApplied: reason,
  ...receipt(0, 0, 0),
});
/** An applied receipt whose orphan sweep removed `ids` (BMO-147): the field only when non-empty. */
const sweeping = (receiptOf: object, ids: readonly string[]) => ({
  ...receiptOf,
  ...(ids.length > 0 ? { removedSymbolIds: ids } : {}),
});
const A_FILE_FS = {
  path: 'a.py',
  name: 'a.py',
  language: 'python',
  content_hash: REV_A,
  revision_id: REV_A,
};

describe('MemoryStore replace-file', () => {
  it('writes a file as one statement and reads it back (INV-3, INV-8, INV-15)', async () => {
    const store = await opened();
    await store.write(TREE);
    expect(await store.write(writeA(3))).toEqual(applied(5, 4, 0));
    const { nodes, edges } = await store.readFile(wp('a.py'));
    expect(byKey(nodes)).toEqual([
      {
        label: 'FILE',
        key: 'a.py',
        properties: {
          ...A_FILE_FS,
          interface_hash: 'i1',
          loc: 3,
          status: 'ready',
          version: 1,
          extract_build: BUILD,
        },
      },
      code('METHOD', A_F, 'a.py', REV_A, 'f'),
      code('MODULE', A_MOD, 'a.py', REV_A, 'a'),
    ]);
    expect(edgeLines(edges)).toEqual([
      `DECLARES ${A_MOD} -> ${A_F}`,
      `DEFINES ${A_F} -> ${S_F}`,
      `DEFINES ${A_MOD} -> ${S_A}`,
      `SOURCE_FILE ${A_MOD} -> a.py`,
    ]);
    expect((await store.nodeKeys('SYMBOL')).toSorted(order)).toEqual([S_A, S_F]);
    expect(await store.stats()).toEqual({ nodeCount: 8, edgeCount: 7, beyondMeasuredScale: false });
    expect(await store.fileStates()).toEqual([
      { file: 'a.py', seq: 3, revision_id: REV_A, nodeCount: 2 },
      { file: 'pkg/b.py', seq: -1, revision_id: REV_B, nodeCount: 0 },
    ]);
    expect(store.auditLog()).toEqual([
      { at: 7, scope: { kind: 'file', file: 'a.py' }, nodesDeleted: 0, calledBy: 'replace-file' },
    ]);
    // The GraphSink half's seq is not the write seq (decision 98).
    expect((await store.inspect()).highWaterSeq).toBe(-1);
  });

  it('needs an open store, and times the write on the clock', async () => {
    const closed = createMemoryStore();
    expect([
      await rejection(closed.write(writeA(1))),
      await rejection(closed.write(del('a.py', 1))),
    ]).toEqual(['STORE_NOT_OPEN', 'STORE_NOT_OPEN']);
    let tick = 100;
    const store = createMemoryStore({ now: () => (tick += 5) });
    await store.open();
    await store.write(TREE);
    expect((await store.write(writeA(1))).durationMs).toBeGreaterThan(0);
    expect((await store.write(del('a.py', 2))).durationMs).toBeGreaterThan(0);
  });

  // Reworked for BMO-147 (was: every SYMBOL survives, decision 104): S_F keeps b.py's CALLS, so it
  // stays; S_A is left with no incoming edge, so the write removes it.
  it("replaces the old subgraph; a SYMBOL another file's edge reaches survives, one left with none goes (INV-12, I-15)", async () => {
    const store = await seeded();
    const next = [
      code('MODULE', A_MOD, 'a.py', REV_A2, 'a'),
      code('METHOD', A_G, 'a.py', REV_A2, 'g'),
    ];
    const declares = e('DECLARES', MOD(A_MOD), METHOD(A_G));
    expect(await store.write(replace('a.py', 2, REV_A2, next, [declares]))).toEqual(
      sweeping(applied(2, 1, 3), [S_A]),
    );
    expect(await store.nodeKeys('METHOD')).toEqual([A_G]);
    expect((await store.nodeKeys('SYMBOL')).toSorted(order)).toEqual([S_F, S_B].toSorted(order));
    const a = await store.readFile(wp('a.py'));
    expect(edgeLines(a.edges)).toEqual([`DECLARES ${A_MOD} -> ${A_G}`]);
    expect(a.nodes.find((n) => n.label === 'FILE')?.properties['version']).toBe(2);
    // b.py's CALLS into a.py's old SYMBOL is b.py's: it stays.
    expect(edgeLines((await store.readFile(wp('pkg/b.py'))).edges)).toContain(
      `CALLS ${B_CALL} -> ${S_F}`,
    );
    expect(store.auditLog().map((x) => [x.scope, x.nodesDeleted, x.calledBy])).toEqual([
      [{ kind: 'file', file: 'a.py' }, 0, 'replace-file'],
      [{ kind: 'file', file: 'pkg/b.py' }, 0, 'replace-file'],
      [{ kind: 'file', file: 'a.py' }, 3, 'replace-file'],
    ]);
  });

  it("never changes another file's nodes or edges (INV-12)", async () => {
    const store = await seeded();
    const before = await store.readFile(wp('pkg/b.py'));
    await store.write(writeA(5, REV_A2));
    await store.write(del('a.py', 6));
    await store.write(writeA(7));
    expect(await store.readFile(wp('pkg/b.py'))).toEqual(before);
  });

  it('merges identity rows and the FILE code half without nulling a property (INV-11)', async () => {
    const store = await seeded();
    await store.write(
      replace(
        'pkg/b.py',
        2,
        REV_A2,
        [
          code('MODULE', B_MOD, 'pkg/b.py', REV_A2, 'b'),
          {
            label: 'SYMBOL',
            key: S_F,
            properties: { fqn: S_F, kind: null, language: undefined, package: 'p1' },
          },
          { label: 'SYMBOL', key: S_H, properties: { fqn: S_H, kind: null, language: undefined } },
          codeHalf('pkg/b.py', { interface_hash: null, loc: 4 }),
        ],
        [e('DEFINES', MOD(B_MOD), SYM(S_H), { note: null, by: undefined })],
      ),
    );
    const graph = await store.readAll();
    const data = (id: string): unknown => graph.nodes.find((n) => n.id === id)?.data;
    expect([data(S_F), data(S_H)]).toStrictEqual([
      { fqn: S_F, language: 'python', kind: 'function', package: 'p1' },
      { fqn: S_H },
    ]);
    const defines = graph.edges.find((x) => x.target === S_H);
    expect(defines).toStrictEqual({ source: B_MOD, target: S_H, type: 'DEFINES' });
    const b = await store.readFile(wp('pkg/b.py'));
    expect(b.nodes.find((n) => n.label === 'FILE')?.properties).toMatchObject({
      interface_hash: 'i2',
      loc: 4,
    });
  });

  it('keeps the FILE filesystem half; the store owns status and version (DQ-01)', async () => {
    const store = await opened();
    await store.write(TREE);
    await store.write(writeA(1));
    await store.write(
      replace('a.py', 2, REV_A2, [
        ...aCode(REV_A2),
        codeHalf('a.py', { status: 'indexing', version: 9, loc: 8 }),
      ]),
    );
    const fileProps = async (): Promise<unknown> =>
      (await store.readFile(wp('a.py'))).nodes.find((n) => n.label === 'FILE')?.properties;
    const expected = {
      ...A_FILE_FS,
      interface_hash: 'i1',
      loc: 8,
      status: 'ready',
      version: 2,
      extract_build: BUILD,
    };
    expect(await fileProps()).toEqual(expected);
    // The filesystem tier re-merges the FILE: the code half survives it.
    await store.write(mergeFiles([fsFile('a.py', REV_A2)]));
    expect(await fileProps()).toEqual({
      ...expected,
      content_hash: REV_A2,
      revision_id: REV_A2,
    });
  });

  it('starts version at 1 and needs no FILE row', async () => {
    const store = await opened();
    await store.write(TREE);
    const sourceFile = e('SOURCE_FILE', MOD(B_MOD), FILE('pkg/b.py'));
    const op = replace(
      'pkg/b.py',
      0,
      REV_B,
      [code('MODULE', B_MOD, 'pkg/b.py', REV_B, 'b')],
      [sourceFile],
    );
    expect(await store.write(op)).toEqual(applied(1, 1, 0));
    const b = await store.readFile(wp('pkg/b.py'));
    expect(b.nodes.find((n) => n.label === 'FILE')?.properties).toMatchObject({
      status: 'ready',
      version: 1,
    });
    expect(edgeLines(b.edges)).toEqual([`SOURCE_FILE ${B_MOD} -> pkg/b.py`]);
  });

  it('answers a write at or below the file seq with stale-seq and changes nothing (INV-13)', async () => {
    const store = await opened();
    await store.write(TREE);
    await store.write(writeA(5));
    const before = await everything(store);
    const late = [
      await store.write(writeA(5, REV_A2)),
      await store.write(writeA(4, REV_A2)),
      await store.write(del('a.py', 5)),
      await store.write(writeA(5)),
    ];
    expect(late).toEqual(Array(4).fill(notApplied({ reason: 'stale-seq', current: 5 })));
    expect(await everything(store)).toEqual(before);
    // The seq is per file: b.py's first write at a lower seq applies.
    expect((await store.write(writeB(2))).applied).toBe(true);
    // delete-file moves the seq too.
    await store.write(del('a.py', 8));
    expect(await store.write(writeA(8, REV_A2))).toEqual(
      notApplied({ reason: 'stale-seq', current: 8 }),
    );
  });

  it('answers an unchanged code revision with revision-unchanged; its seq still counts', async () => {
    const store = await opened();
    await store.write(TREE);
    await store.write(writeA(3));
    const before = await store.readAll();
    const auditBefore = store.auditLog();
    expect(
      await store.write(replace('a.py', 4, REV_A, [code('MODULE', A_MOD, 'a.py', REV_A, 'other')])),
    ).toEqual(notApplied({ reason: 'revision-unchanged', revision_id: REV_A }));
    expect([await store.readAll(), store.auditLog()]).toEqual([before, auditBefore]);
    expect((await store.fileStates()).find((s) => s.file === 'a.py')?.seq).toBe(4);
    expect(await store.write(writeA(4, REV_A2))).toEqual(
      notApplied({ reason: 'stale-seq', current: 4 }),
    );
    // The record still holds REV_A.
    expect(await store.write(writeA(5))).toEqual(
      notApplied({ reason: 'revision-unchanged', revision_id: REV_A }),
    );
    expect((await store.write(writeA(6, REV_A2))).applied).toBe(true);
  });

  it("keys revision-unchanged on the code tier's last revision, never the FILE's", async () => {
    const store = await opened();
    await store.write(TREE);
    // The FILE already says REV_A; the code tier has written nothing.
    expect((await store.write(writeA(0))).applied).toBe(true);
    // After delete-file the file has no code revision: the same revision writes again.
    await store.write(del('a.py', 1));
    expect(await store.write(writeA(2))).toMatchObject({ applied: true, nodesDeleted: 0 });
    expect(await store.nodeKeys('MODULE')).toEqual([A_MOD]);
  });

  it('reads back the revision each tier wrote; code nodes go stale against their FILE (INV-14)', async () => {
    const store = await opened();
    await store.write(TREE);
    await store.write(writeA(1));
    const revisions = async (): Promise<unknown[]> =>
      (await store.readFile(wp('a.py'))).nodes
        .filter((n) => n.label !== 'FILE')
        .map((n) => n.properties['revision_id']);
    expect(await revisions()).toEqual([REV_A, REV_A]);
    // The disk moves on before the code tier does: both code nodes are stale, no SYMBOL is.
    await store.write(mergeFiles([fsFile('a.py', REV_A2)]));
    expect((await store.fileStates()).find((s) => s.file === 'a.py')?.revision_id).toBe(REV_A2);
    expect(await store.staleNodes()).toEqual([
      { id: A_F, file: 'a.py', node_revision: REV_A, file_revision: REV_A2 },
      { id: A_MOD, file: 'a.py', node_revision: REV_A, file_revision: REV_A2 },
    ]);
    await store.write(writeA(2, REV_A2));
    expect([await store.staleNodes(), await revisions()]).toEqual([[], [REV_A2, REV_A2]]);
  });

  it('leaves the prior subgraph exactly as it was when a write is rejected (INV-20)', async () => {
    const store = await seeded();
    const before = await everything(store);
    const torn = replace('a.py', 2, REV_A2, ROWS2, [
      ...A_EDGES,
      e('DEFINES', METHOD(A_F), SYM('`zz.py`/gone().')),
    ]);
    expect(await rejection(store.write(torn))).toBe('WRITE_SHAPE_VIOLATION');
    expect(await everything(store)).toEqual(before);
    // The rejected write took no seq.
    expect((await store.write(writeA(2, REV_A2))).applied).toBe(true);
  });

  it('merges every edge on (source, type, target)', async () => {
    const store = await seeded();
    const edgesBefore = (await store.stats()).edgeCount;
    const twice = [...A_EDGES, A_DECLARES, alias({ via: 'x' })];
    expect(await store.write(replace('a.py', 2, REV_A2, aRows(REV_A2), twice))).toEqual(
      applied(5, 6, 2),
    );
    const again = [...A_EDGES, alias({ via: null, weight: 2 })];
    expect(await store.write(replace('a.py', 3, REV_A, aRows(REV_A), again))).toEqual(
      applied(5, 5, 2),
    );
    expect((await store.stats()).edgeCount).toBe(edgesBefore + 1);
    const aliasEdges = (await store.readAll()).edges.filter((x) => x.type === 'ALIAS_OF');
    expect(aliasEdges).toEqual([
      { source: S_A, target: S_B, type: 'ALIAS_OF', data: { via: 'x', weight: 2 } },
    ]);
  });

  it('retains nothing of the op and mutates none of it', async () => {
    const store = await opened();
    await store.write(TREE);
    const names = ['path'];
    const importRow: NodeRow = {
      label: 'IMPORT',
      key: 'file:a.py:IMPORT:$root:0',
      properties: { file: 'a.py', revision_id: REV_A, range: RANGE, imported_names: names },
    };
    const op = replace('a.py', 1, REV_A, [...aRows(REV_A), importRow], A_EDGES);
    const frozen = structuredClone(op);
    deepFreeze(frozen);
    expect((await store.write(frozen)).applied).toBe(true);
    await store.write(del('a.py', 2));
    await store.write({ ...op, seq: 3 });
    names.push('sep');
    const written = (await store.readFile(wp('a.py'))).nodes.find((n) => n.label === 'IMPORT');
    expect(written?.properties['imported_names']).toEqual(['path']);
  });

  it('a list is copied whatever it holds, and one that cannot be copied refuses the write', async () => {
    const store = await opened();
    await store.write(TREE);
    const inner = ['x'];
    const given = ['a', 1, true, null, inner];
    const op = replace('a.py', 1, REV_A, [...aRows(REV_A), listRow(REV_A, given)], A_EDGES);
    expect((await store.write(op)).applied).toBe(true);
    inner.push('y');
    given.push('late');
    const held = async () =>
      (await store.readFile(wp('a.py'))).nodes.find((n) => n.label === 'IMPORT')?.properties[
        'imported_names'
      ];
    expect(await held()).toEqual(['a', 1, true, null, ['x']]);
    const refused = [...aRows(REV_A2), listRow(REV_A2, ['a', () => 1])];
    await expect(store.write(replace('a.py', 2, REV_A2, refused, A_EDGES))).rejects.toMatchObject({
      name: 'DataCloneError',
    });
    expect(await held()).toEqual(['a', 1, true, null, ['x']]);
  });

  it('deletes unknown-label nodes of the file, and no other label that carries a file', async () => {
    const store = await opened();
    await store.write(TREE);
    const kept = ['SYMBOL', 'TAG', 'COMMUNITY', 'DIRECTORY', 'FILE', 'META_DATA'];
    const planted: GraphNode[] = kept.map((type) => ({
      id: `x:${type}`,
      type,
      data: { file: 'a.py' },
    }));
    await plant(store, [
      ...planted,
      { id: 'file:a.py:STMT:$root:0', type: 'STMT', data: { file: 'a.py' } },
    ]);
    expect(await store.write(writeA(1))).toMatchObject({ applied: true, nodesDeleted: 1 });
    // Reworked for BMO-147: a.py's S_A and S_F lose their DEFINES and go too (2 + 2). The planted
    // SYMBOL has no incoming edge either, but no edge of a.py touched it: the sweep is the write's.
    expect(await store.write(del('a.py', 2))).toEqual(sweeping(applied(0, 0, 4), [S_A, S_F]));
    const ids = (await store.readAll()).nodes.map((n) => n.id);
    expect(kept.filter((type) => !ids.includes(`x:${type}`))).toEqual([]);
    expect(ids.includes('file:a.py:STMT:$root:0')).toBe(false);
  });

  it("removes every edge into the file's old nodes, wherever it starts (I-8)", async () => {
    const store = await seeded();
    const into: GraphEdge = { source: B_CALL, target: A_F, type: 'TARGETS' };
    const targets = async (): Promise<unknown[]> =>
      (await store.readAll()).edges.filter((x) => x.type === 'TARGETS');
    await plant(store, [], [into]);
    await store.write(writeA(2, REV_A2));
    expect(await targets()).toEqual([]);
    await plant(store, [], [into]);
    await store.write(del('a.py', 3));
    expect(await targets()).toEqual([]);
  });

  it('merges TAG rows on their name and keeps them past the file (identity)', async () => {
    const store = await seeded();
    const tag: NodeRow = { label: 'TAG', key: 'deprecated', properties: { name: 'deprecated' } };
    const tagged = e('TAGGED_BY', SYM(S_F), ['TAG', 'deprecated']);
    expect(
      await store.write(replace('a.py', 2, REV_A2, [...aRows(REV_A2), tag], [...A_EDGES, tagged])),
    ).toEqual(applied(6, 5, 2));
    await store.write(del('a.py', 3));
    expect(await store.nodeKeys('TAG')).toEqual(['deprecated']);
    expect((await store.readAll()).edges).toContainEqual({
      source: S_F,
      target: 'deprecated',
      type: 'TAGGED_BY',
    });
  });

  it("escapes the file's path in its ids: a ':' path (makeNodeId)", async () => {
    const store = await opened();
    await store.write(mergeFiles([fsFile('a:b.py', REV_A)]));
    const mod = 'file:a%3Ab.py:MODULE:$root';
    const sourceFile = e('SOURCE_FILE', MOD(mod), FILE('a:b.py'));
    const op = replace(
      'a:b.py',
      0,
      REV_A,
      [code('MODULE', mod, 'a:b.py', REV_A, 'a')],
      [sourceFile],
    );
    expect(await store.write(op)).toEqual(applied(1, 1, 0));
    expect(edgeLines((await store.readFile(wp('a:b.py'))).edges)).toEqual([
      `SOURCE_FILE ${mod} -> a:b.py`,
    ]);
    const raw = replace('a:b.py', 1, REV_A2, [
      code('MODULE', 'file:a:b.py:MODULE:$root', 'a:b.py', REV_A2, 'a'),
    ]);
    expect(await rejection(store.write(raw))).toBe('OWNERSHIP_VIOLATION');
  });

  it("keeps a file's seq past the removal and return of its FILE (INV-13)", async () => {
    const store = await opened();
    await store.write(TREE);
    await store.write(writeA(5));
    await store.write(mergeFiles([], ['a.py']));
    await store.write(mergeFiles([fsFile('a.py', REV_A2)]));
    expect(await store.write(writeA(3, REV_A2))).toEqual(
      notApplied({ reason: 'stale-seq', current: 5 }),
    );
  });

  it("refuses a row whose id another file's node holds (INV-12)", async () => {
    const store = await opened();
    await store.write(TREE);
    const ghost = 'file:a.py:METHOD:ghost';
    await plant(store, [
      { id: ghost, type: 'METHOD', data: { file: 'pkg/b.py', revision_id: REV_B } },
    ]);
    const before = await everything(store);
    const op = replace('a.py', 1, REV_A, [
      ...aRows(REV_A),
      code('METHOD', ghost, 'a.py', REV_A, 'g'),
    ]);
    expect(await rejection(store.write(op))).toBe('OWNERSHIP_VIOLATION');
    expect(await everything(store)).toEqual(before);
  });

  it.each([
    ['a negative seq', replace('a.py', -1, REV_A2, ROWS2), W],
    ['a fractional seq', replace('a.py', 2.5, REV_A2, ROWS2), W],
    ['a NaN seq', replace('a.py', Number.NaN, REV_A2, ROWS2), W],
    ['the root as its file', replace('.', 2, REV_A2, []), W],
    ['a delete-file at a negative seq', del('a.py', -1), W],
    ['a delete-file of the root', del('.', 2), W],
    ['a delete-file of a path outside the workspace', forged(del('a.py', 2), '/a.py'), W],
    ['an unsafe integer seq', replace('a.py', Number.MAX_SAFE_INTEGER + 1, REV_A2, ROWS2), W],
    ['a file with no FILE node', replace('zz.py', 0, REV_A2, []), W],
    ['an unknown label', plus(relabel(ODD, 'BOGUS')), W],
    ['two rows with one key', plus(code('METHOD', A_F, 'a.py', REV_A2, 'f2')), W],
    ['two SYMBOL rows with one key', plus(sym(S_A, 'other')), W],
    ['two FILE rows', plus(codeHalf('a.py', { loc: 1 })), W],
    [
      'a TAG whose name is not its key',
      plus({ label: 'TAG', key: 't1', properties: { name: 't2' } }),
      W,
    ],
    ['a SYMBOL whose fqn is not its key', plus({ ...sym(S_F, 'x'), key: S_G }), W],
    ['an edge onto no node', plusEdge(e('DEFINES', METHOD(A_F), SYM('`zz.py`/no().'))), W],
    ['an endpoint of the wrong label', plusEdge(e('DECLARES', MOD(A_MOD), METHOD(A_MOD))), W],
    [
      'an edge onto a node this write deletes',
      aOp(NO_F, [e('DECLARES', MOD(A_MOD), METHOD(A_F))]),
      W,
    ],
    ['an unknown edge type', plusEdge(BOGUS_EDGE), W],
    ['a row of another file', oddWith({ properties: { ...ODD.properties, file: 'pkg/b.py' } }), O],
    ["a key with another file's prefix", oddWith({ key: 'file:pkg/b.py:METHOD:z' }), O],
    ['a key that only starts like the file id', oddWith({ key: 'file:a.pyx:METHOD:z' }), O],
    ["another file's FILE row", plus(codeHalf('pkg/b.py', { loc: 9 })), O],
    ['a filesystem-owned FILE property', fileHalf({ revision_id: REV_A2 }), O],
    ["the FILE's name", fileHalf({ loc: 2, name: 'x.py' }), O],
    ['a FILE property outside the schema', fileHalf({ bogus: 1 }), O],
    ['a DIRECTORY row', plus(dirRow('pkg')), O],
    ['a COMMUNITY row (INV-10)', plus({ label: 'COMMUNITY', key: 'c1', properties: {} }), O],
    ['a META_DATA row', plus({ label: 'META_DATA', key: 'meta', properties: {} }), O],
    ['an overlay edge (INV-10)', plusEdge(e('DEPENDS_ON', FILE('a.py'), FILE('a.py'))), O],
    ['a HAS_ENTRY edge', plusEdge(e('HAS_ENTRY', ['DIRECTORY', '.'], FILE('a.py'))), O],
    ["an edge from another file's node", plusEdge(e('CALLS', CALL(B_CALL), SYM(S_A))), O],
    ["an edge onto another file's node", plusEdge(e('DECLARES', MOD(A_MOD), CALL(B_CALL))), O],
    ["SOURCE_FILE onto b.py's FILE", plusEdge(e('SOURCE_FILE', MOD(A_MOD), FILE('pkg/b.py'))), O],
    ['an edge onto a DIRECTORY', plusEdge(e('DECLARES', MOD(A_MOD), ['DIRECTORY', 'pkg'])), O],
  ])('refuses %s and changes nothing', async (_label, op, expected) => {
    const store = await seeded();
    const before = await everything(store);
    expect(await rejection(store.write(op))).toBe(expected);
    expect(await everything(store)).toEqual(before);
  });
});

// ── controller decision 138 (amends C-STORE F-1): a replace-file whose revision is unchanged
// applies when its resolve edges (CALLS, IMPORTS, INHERITS_FROM from the file's nodes) differ from
// the stored ones, and is revision-unchanged only when both are equal. Expected values come from
// writeFileOp's doc comment and the ops below; pkg/b.py is the importer, a.py the definer. ──
const B_IMP = 'file:pkg/b.py:IMPORT:$root:0';
const B_CALL2 = 'file:pkg/b.py:CALL:$root:1';
const B_CLS = 'file:pkg/b.py:TYPE_DECL:K';
const S_K = '`pkg/b.py`/K#';
const S_BASE = '`a.py`/Base#';
const IMP = (key: string): readonly [NodeLabel, string] => ['IMPORT', key];
const TD = (key: string): readonly [NodeLabel, string] => ['TYPE_DECL', key];
// Ten rows: five file-owned nodes, two SYMBOLs of its own, the FILE half, and two carried
// SYMBOLs (the definer's rows, as the resolve pass carries them) so every variant's target exists.
// No file defines either carried SYMBOL, so each stays only while one of b.py's edges reaches it
// (BMO-147): seeded138's write already swept S_G, and a variant that reaches neither sweeps both.
const B_ROWS: readonly NodeRow[] = [
  code('MODULE', B_MOD, 'pkg/b.py', REV_B, 'b'),
  code('CALL', B_CALL, 'pkg/b.py', REV_B, 'f'),
  code('CALL', B_CALL2, 'pkg/b.py', REV_B, 'f'),
  code('IMPORT', B_IMP, 'pkg/b.py', REV_B, 'f'),
  code('TYPE_DECL', B_CLS, 'pkg/b.py', REV_B, 'K'),
  sym(S_B, 'module'),
  sym(S_K, 'class'),
  codeHalf('pkg/b.py', { interface_hash: 'i2', loc: 4 }),
  sym(S_BASE, 'class'),
  sym(S_G, 'function'),
];
const B_STRUCTURE: readonly EdgeRow[] = [
  e('DEFINES', MOD(B_MOD), SYM(S_B)),
  e('DEFINES', TD(B_CLS), SYM(S_K)),
  e('DECLARES', MOD(B_MOD), IMP(B_IMP)),
  e('DECLARES', MOD(B_MOD), TD(B_CLS)),
  e('IN_SCOPE', CALL(B_CALL), MOD(B_MOD)),
  e('IN_SCOPE', CALL(B_CALL2), MOD(B_MOD)),
  e('SOURCE_FILE', MOD(B_MOD), FILE('pkg/b.py')),
];
const CALL_PROPS = { status: 'resolved', confidence: 0.8, resolvedBy: 'python-path' };
const calls = (to: string, properties: Properties = CALL_PROPS): EdgeRow =>
  e('CALLS', CALL(B_CALL), SYM(to), properties);
const imports = (to: string, status = 'resolved'): EdgeRow =>
  e('IMPORTS', IMP(B_IMP), SYM(to), { status });
const extendsOf = (to: string): EdgeRow =>
  e('INHERITS_FROM', TD(B_CLS), SYM(to), { relation: 'extends' });
/** A use of a.py's f by the module, at a place. */
const used = (line: number, column: number): EdgeRow =>
  e('REFERENCES', MOD(B_MOD), SYM(S_F), { line, column, status: 'resolved' });
const ALL3: readonly EdgeRow[] = [calls(S_F), imports(S_F), extendsOf(S_BASE)];
/** ALL3 with the CALLS edge's properties replaced by `properties`. */
const callAs = (properties: Properties): EdgeRow[] => [
  calls(S_F, properties),
  imports(S_F),
  extendsOf(S_BASE),
];
const writeBR = (seq: number, resolve: readonly EdgeRow[], rows = B_ROWS): ReplaceOp =>
  replace('pkg/b.py', seq, REV_B, rows, [...B_STRUCTURE, ...resolve]);
/** TREE, a.py at seq 1, then pkg/b.py at seq 1 with its three resolve edges. */
async function seeded138(): Promise<MemoryStore> {
  const store = await opened();
  await store.write(TREE);
  await store.write(writeA(1));
  await store.write(writeBR(1, ALL3));
  return store;
}
const RESOLVE_TYPES = new Set(['CALLS', 'IMPORTS', 'INHERITS_FROM', 'REFERENCES']);
const sortedProps = (p: Properties): string =>
  JSON.stringify(Object.entries(p).toSorted(([x], [y]) => order(x, y)));
/** The resolve edges of some rows, one line each with their properties, key order aside. */
const resolveSet = (rows: readonly EdgeRow[]): string[] =>
  rows
    .filter((r) => RESOLVE_TYPES.has(r.type))
    .map((r) => `${edgeLine(r)} ${sortedProps(r.properties)}`)
    .toSorted(order);
const graphAndAudit = async (store: MemoryStore): Promise<unknown> => ({
  graph: await store.readAll(),
  audit: store.auditLog(),
});
const bState = async (store: MemoryStore) =>
  (await store.fileStates()).find((s) => s.file === 'pkg/b.py');

/** ALL3 whose CALLS also carries an array and an object (fresh copies each call). */
const nested = (via: readonly string[], meta: Properties): EdgeRow[] =>
  callAs({ ...CALL_PROPS, via: [...via], meta: { ...meta } });

describe('MemoryStore replace-file: an unchanged revision with other resolve edges applies (decision 138)', () => {
  it.each([
    // Reworked for BMO-147: the third column is what the write's sweep removes, the carried S_G and
    // S_BASE each when no edge of the variant reaches it (S_F keeps a.py's DEFINES).
    ['a CALLS retargeted', [calls(S_G), imports(S_F), extendsOf(S_BASE)], []],
    // Loop 13 decision 596: a use of a function as a value, the only thing that changed.
    ['a REFERENCES added', [...ALL3, used(1, 4)], [S_G]],
    ['two REFERENCES of one function added', [...ALL3, used(1, 4), used(1, 9)], [S_G]],
    ['a CALLS dropped', [imports(S_F), extendsOf(S_BASE)], [S_G]],
    ['a CALLS property dropped', callAs({ status: 'resolved', resolvedBy: 'python-path' }), [S_G]],
    ['a CALLS property added', callAs({ ...CALL_PROPS, reason: 'builtin' }), [S_G]],
    ['a CALLS property changed', callAs({ ...CALL_PROPS, confidence: 0.9 }), [S_G]],
    // Review A1: the same (type, target) from another source.
    [
      'a CALLS moved to another CALL',
      [e('CALLS', CALL(B_CALL2), SYM(S_F), CALL_PROPS), imports(S_F), extendsOf(S_BASE)],
      [S_G],
    ],
    ['an IMPORTS added', [...ALL3, imports(S_G)], []],
    // Review B1: an endpoint the op spells by key and the graph by node id (a replay must still match).
    [
      'an IMPORTS onto its own FILE',
      [...ALL3, e('IMPORTS', IMP(B_IMP), FILE('pkg/b.py'), { status: 'resolved' })],
      [S_G],
    ],
    [
      'an IMPORTS status changed',
      [calls(S_F), imports(S_F, 'ambiguous'), extendsOf(S_BASE)],
      [S_G],
    ],
    ['an IMPORTS dropped', [calls(S_F), extendsOf(S_BASE)], [S_G]],
    ['an INHERITS_FROM retargeted', [calls(S_F), imports(S_F), extendsOf(S_G)], [S_BASE]],
    ['an INHERITS_FROM dropped', [calls(S_F), imports(S_F)], [S_BASE, S_G]],
    ['every resolve edge dropped', [], [S_BASE, S_G]],
  ] as const)(
    '%s: applied as one statement; a replay of it is revision-unchanged',
    async (_label, resolve, swept) => {
      const store = await seeded138();
      const aBefore = await store.readFile(wp('a.py'));
      const op = writeBR(2, resolve);
      // INV-13: stale-seq is answered before the edges are looked at.
      expect(await store.write({ ...op, seq: 1 })).toEqual(
        notApplied({ reason: 'stale-seq', current: 1 }),
      );
      // INV-3, INV-8: one statement, b.py's five file-owned nodes deleted (and what the sweep took),
      // one audit entry.
      expect(await store.write(op)).toEqual(
        sweeping(applied(10, 7 + resolve.length, 5 + swept.length), swept),
      );
      expect(store.auditLog().at(-1)).toEqual({
        at: 7,
        scope: { kind: 'file', file: 'pkg/b.py' },
        nodesDeleted: 5 + swept.length,
        calledBy: 'replace-file',
      });
      const gone: ReadonlySet<string> = new Set(swept);
      expect((await store.nodeKeys('SYMBOL')).filter((key) => gone.has(key))).toEqual([]);
      // INV-15: read-your-writes; the store holds exactly the op's resolve edges now.
      const { nodes, edges } = await store.readFile(wp('pkg/b.py'));
      expect(resolveSet(edges)).toEqual(resolveSet(op.edges));
      expect(nodes.find((n) => n.label === 'FILE')?.properties).toMatchObject({
        revision_id: REV_B,
        status: 'ready',
        version: 2,
      });
      // INV-14: the revision read back is the one written; nothing went stale.
      expect(await bState(store)).toEqual({
        file: 'pkg/b.py',
        seq: 2,
        revision_id: REV_B,
        nodeCount: 5,
      });
      expect(await store.staleNodes()).toEqual([]);
      // INV-12: the definer is untouched.
      expect(await store.readFile(wp('a.py'))).toEqual(aBefore);
      // The replay guarantee: the same op again is a reported no-op whose seq still counts.
      const after = await graphAndAudit(store);
      expect(await store.write({ ...op, seq: 3 })).toEqual(
        notApplied({ reason: 'revision-unchanged', revision_id: REV_B }),
      );
      expect(await graphAndAudit(store)).toEqual(after);
      expect((await bState(store))?.seq).toBe(3);
      expect(await store.write({ ...op, seq: 3 })).toEqual(
        notApplied({ reason: 'stale-seq', current: 3 }),
      );
    },
  );

  // These pin what must stay a no-op: they pass before the implementation by design.
  it.each([
    ['in another order', writeBR(2, ALL3.toReversed())],
    ['with an edge twice', writeBR(2, [calls(S_F), ...ALL3])],
    [
      'with a null and an undefined property',
      writeBR(2, callAs({ ...CALL_PROPS, reason: null, extra: undefined })),
    ],
    [
      'with its properties in another key order',
      writeBR(2, callAs({ resolvedBy: 'python-path', confidence: 0.8, status: 'resolved' })),
    ],
    [
      'split over two rows of one triple',
      writeBR(2, [
        calls(S_F, { status: 'resolved' }),
        calls(S_F, { confidence: 0.8, resolvedBy: 'python-path' }),
        imports(S_F),
        extendsOf(S_BASE),
      ]),
    ],
    [
      'with other node rows and other structural edges',
      replace(
        'pkg/b.py',
        2,
        REV_B,
        [
          ...B_ROWS.filter((r) => r.key !== S_G),
          code('METHOD', 'file:pkg/b.py:METHOD:m', 'pkg/b.py', REV_B, 'm'),
        ],
        [...ALL3, e('DEFINES', MOD(B_MOD), SYM(S_B))],
      ),
    ],
    // Review A2: a later row's value wins, and each row is pruned before it is merged.
    [
      'split over two rows, the later value winning',
      writeBR(2, [calls(S_F, { ...CALL_PROPS, status: 'ambiguous' }), ...ALL3]),
    ],
    [
      'with a later row whose null is pruned before the merge',
      writeBR(2, [...ALL3, calls(S_F, { status: null })]),
    ],
  ] as const)(
    'the same resolve edges %s: revision-unchanged, nothing written',
    async (_label, op) => {
      const store = await seeded138();
      const before = await graphAndAudit(store);
      expect(await store.write(op)).toEqual(
        notApplied({ reason: 'revision-unchanged', revision_id: REV_B }),
      );
      expect(await graphAndAudit(store)).toEqual(before);
      expect((await bState(store))?.seq).toBe(2);
    },
  );

  it('a replay of the op that wrote the file is revision-unchanged at every later seq', async () => {
    const store = await seeded138();
    const before = await graphAndAudit(store);
    const replays = [
      await store.write(writeBR(1, ALL3)),
      await store.write(writeBR(2, ALL3)),
      await store.write(writeBR(5, ALL3)),
    ];
    expect(replays).toEqual([
      notApplied({ reason: 'stale-seq', current: 1 }),
      notApplied({ reason: 'revision-unchanged', revision_id: REV_B }),
      notApplied({ reason: 'revision-unchanged', revision_id: REV_B }),
    ]);
    expect(await graphAndAudit(store)).toEqual(before);
  });

  it("another file's edges into the file's SYMBOLs are never its own; its own CALLS are (INV-12)", async () => {
    const store = await seeded138();
    const before = await graphAndAudit(store);
    // b.py's CALLS and IMPORTS end on a.py's f: a.py has no resolve edge of its own.
    expect(await store.write(writeA(2))).toEqual(
      notApplied({ reason: 'revision-unchanged', revision_id: REV_A }),
    );
    expect(await graphAndAudit(store)).toEqual(before);
    // a.py at the same revision with a CALLS of its own: that differs, so it applies.
    const A_CALL = 'file:a.py:CALL:$root:0';
    const withCall = replace(
      'a.py',
      3,
      REV_A,
      [...aRows(REV_A), code('CALL', A_CALL, 'a.py', REV_A, 'h')],
      [...A_EDGES, e('CALLS', CALL(A_CALL), SYM(S_B), { status: 'resolved' })],
    );
    const bBefore = await store.readFile(wp('pkg/b.py'));
    expect(await store.write(withCall)).toEqual(applied(6, 5, 2));
    expect(await store.readFile(wp('pkg/b.py'))).toEqual(bBefore);
  });

  it("a resolve edge from one of the file's nodes counts whoever put it there", async () => {
    const store = await seeded138();
    // The GraphSink half adds a CALLS from b.py's CALL that no op of b.py wrote. Reworked for
    // BMO-147: it plants S_G too (seeded138's write swept it), and the write that drops the planted
    // CALLS leaves S_G with no incoming edge, so it goes.
    await plant(
      store,
      [{ id: S_G, type: 'SYMBOL', data: { fqn: S_G } }],
      [{ source: B_CALL, target: S_G, type: 'CALLS', data: CALL_PROPS }],
    );
    expect(await store.write(writeBR(2, ALL3))).toEqual(sweeping(applied(10, 10, 6), [S_G]));
    expect(resolveSet((await store.readFile(wp('pkg/b.py'))).edges)).toEqual(resolveSet(ALL3));
  });

  // Review A3: values compare as JSON, nested key order aside, never by reference.
  it('property values compare as JSON: a fresh equal array or object matches, a reordered array does not', async () => {
    const store = await opened();
    await store.write(TREE);
    await store.write(writeA(1));
    await store.write(writeBR(1, nested(['m', 'n'], { a: 1, b: 2 })));
    expect(await store.write(writeBR(2, nested(['m', 'n'], { b: 2, a: 1 })))).toEqual(
      notApplied({ reason: 'revision-unchanged', revision_id: REV_B }),
    );
    expect((await store.write(writeBR(3, nested(['n', 'm'], { a: 1, b: 2 })))).applied).toBe(true);
  });

  // Post-implementation (sabotage file-writes #3, a test gap): arrays of other lengths differ,
  // whichever side is the longer.
  it.each([
    ['a stored array the incoming one extends', ['m', 'n'], ['m', 'n', 'o']],
    ['an incoming array the stored one extends', ['m', 'n', 'o'], ['m', 'n']],
  ] as const)('%s: applied', async (_label, stored, incoming) => {
    const store = await opened();
    await store.write(TREE);
    await store.write(writeA(1));
    await store.write(writeBR(1, nested(stored, { a: 1 })));
    expect((await store.write(writeBR(2, nested(incoming, { a: 1 })))).applied).toBe(true);
  });

  // Review B2: the stored side merges a triple held twice in graph order, null-pruned.
  it.each([
    ['the same data', CALL_PROPS, false],
    ['a later status', { status: 'ambiguous' }, true],
    ['a null reason', { reason: null }, false],
  ] as const)('a stored CALLS held twice, the second with %s', async (_label, data, differs) => {
    const store = await seeded138();
    await plant(store, [], [{ source: B_CALL, target: S_F, type: 'CALLS', data }]);
    expect((await store.write(writeBR(2, ALL3))).applied).toBe(differs);
  });

  it.each([
    ['a dangling CALLS', [...ALL3, calls('`zz.py`/gone().')], W],
    [
      "a CALLS from another file's node",
      [...ALL3, e('CALLS', METHOD(A_F), SYM(S_G), CALL_PROPS)],
      O,
    ],
  ] as const)(
    'an op whose resolve edges differ is checked like any other: %s is refused and takes no seq (INV-20)',
    async (_label, resolve, expected) => {
      const store = await seeded138();
      const before = await everything(store);
      expect(await rejection(store.write(writeBR(2, resolve)))).toBe(expected);
      expect(await everything(store)).toEqual(before);
      expect((await store.write(writeBR(2, [imports(S_F)]))).applied).toBe(true);
    },
  );
});

// ── U6d.1b (controller decisions 148, 155): the resolution carrier is resolve output too. A
// replace-file whose revision and resolve edges are unchanged applies when the carrier
// (resolution_status, resolution_reason, target_module on the file's file-owned nodes) differs, and
// is revision-unchanged only when it is equal, null-pruned, key order aside. Expected values from
// writeFileOp's doc comment. ──
const IMP_CARRIER: Properties = {
  resolution_status: ['unresolved'],
  resolution_reason: ['name-not-exported'],
  target_module: ['a.py'],
};
const CALL_CARRIER: Properties = {
  resolution_status: 'unresolved',
  resolution_reason: 'no-definition',
};
/** B_ROWS with `carried` merged into the properties of the rows of those keys. */
const carrying = (carried: Readonly<Record<string, Properties>>): NodeRow[] =>
  B_ROWS.map((row) => {
    const extra = carried[row.key];
    return extra === undefined ? row : { ...row, properties: { ...row.properties, ...extra } };
  });
const writeBC = (seq: number, carried: Readonly<Record<string, Properties>>): ReplaceOp =>
  writeBR(seq, ALL3, carrying(carried));
const CARRIER_KEYS = ['resolution_status', 'resolution_reason', 'target_module'];
/** Each b.py node's carrier properties as the store holds them, nodes with none left out. */
async function carriersOf(store: MemoryStore): Promise<Record<string, Properties>> {
  const out: Record<string, Properties> = {};
  for (const row of (await store.readFile(wp('pkg/b.py'))).nodes) {
    const held = Object.entries(row.properties).filter(([k]) => CARRIER_KEYS.includes(k));
    if (held.length > 0) out[row.key] = Object.fromEntries(held);
  }
  return out;
}

describe('MemoryStore replace-file: an unchanged revision with another resolution carrier applies (U6d.1b)', () => {
  it.each([
    ['none', {}, 'added to an IMPORT', { [B_IMP]: IMP_CARRIER }],
    ['none', {}, 'added to a CALL', { [B_CALL2]: CALL_CARRIER }],
    ['an IMPORT carrier', { [B_IMP]: IMP_CARRIER }, 'removed', {}],
    [
      'an IMPORT carrier',
      { [B_IMP]: IMP_CARRIER },
      'with one list entry changed',
      { [B_IMP]: { ...IMP_CARRIER, target_module: [''] } },
    ],
    [
      'an IMPORT carrier',
      { [B_IMP]: IMP_CARRIER },
      'with a list entry added',
      {
        [B_IMP]: {
          resolution_status: ['unresolved', ''],
          resolution_reason: ['name-not-exported', ''],
          target_module: ['a.py', ''],
        },
      },
    ],
    [
      'an IMPORT carrier',
      { [B_IMP]: IMP_CARRIER },
      'with one of its three properties dropped',
      { [B_IMP]: { resolution_status: ['unresolved'], resolution_reason: ['name-not-exported'] } },
    ],
    [
      'a CALL carrier',
      { [B_CALL2]: CALL_CARRIER },
      'with another reason',
      { [B_CALL2]: { ...CALL_CARRIER, resolution_reason: 'receiver-unknown' } },
    ],
    [
      'a CALL carrier',
      { [B_CALL2]: CALL_CARRIER },
      'moved to another CALL',
      { [B_CALL]: CALL_CARRIER },
    ],
  ] as const)(
    'stored %s, the op %s: applied, and the store holds the op carrier; its replay is revision-unchanged',
    async (_stored, seed, _label, incoming) => {
      const store = await opened();
      await store.write(TREE);
      await store.write(writeA(1));
      await store.write(writeBC(1, seed));
      expect(await carriersOf(store)).toEqual(seed);
      expect((await store.write(writeBC(2, incoming))).applied).toBe(true);
      expect(await carriersOf(store)).toEqual(incoming);
      expect(await store.write(writeBC(3, incoming))).toEqual(
        notApplied({ reason: 'revision-unchanged', revision_id: REV_B }),
      );
    },
  );

  const BOTH = { [B_IMP]: IMP_CARRIER, [B_CALL2]: CALL_CARRIER };
  it.each([
    ['equal', writeBC(2, BOTH)],
    [
      'in another key order',
      writeBC(2, {
        [B_CALL2]: { resolution_reason: 'no-definition', resolution_status: 'unresolved' },
        [B_IMP]: {
          target_module: ['a.py'],
          resolution_reason: ['name-not-exported'],
          resolution_status: ['unresolved'],
        },
      }),
    ],
    [
      'with a null carrier property, pruned',
      writeBC(2, { ...BOTH, [B_CALL]: { resolution_status: null, target_module: undefined } }),
    ],
    [
      'with another non-carrier node property',
      writeBR(
        2,
        ALL3,
        carrying(BOTH).map((row) =>
          row.key === B_IMP ? { ...row, properties: { ...row.properties, name: 'other' } } : row,
        ),
      ),
    ],
    [
      'with a carrier-named property on a SYMBOL row, which is no file-owned node',
      writeBR(
        2,
        ALL3,
        carrying(BOTH).map((row) =>
          row.key === S_K
            ? { ...row, properties: { ...row.properties, resolution_status: 'unresolved' } }
            : row,
        ),
      ),
    ],
  ] as const)('the same carrier %s: revision-unchanged, nothing written', async (_label, op) => {
    const store = await opened();
    await store.write(TREE);
    await store.write(writeA(1));
    await store.write(writeBC(1, BOTH));
    const before = await graphAndAudit(store);
    expect(await store.write(op)).toEqual(
      notApplied({ reason: 'revision-unchanged', revision_id: REV_B }),
    );
    expect(await graphAndAudit(store)).toEqual(before);
  });

  it("another file's carrier is never this file's", async () => {
    const store = await seeded138();
    const withCarrier = replace(
      'a.py',
      2,
      REV_A,
      aRows(REV_A).map((row) =>
        row.key === A_F ? { ...row, properties: { ...row.properties, ...CALL_CARRIER } } : row,
      ),
      A_EDGES,
    );
    // a.py's own node gained a carrier: a.py's op applies.
    expect((await store.write(withCarrier)).applied).toBe(true);
    // b.py's replay compares b.py's nodes only.
    expect(await store.write(writeBR(2, ALL3))).toEqual(
      notApplied({ reason: 'revision-unchanged', revision_id: REV_B }),
    );
  });
});

// Post-implementation (named in the PR): sabotage #26 survived (no test read GraphNode.name),
// and the review of the implementation found an edge merge that collapsed other files' duplicates.
describe('MemoryStore replace-file, after the implementation', () => {
  it("names a created node from its name property and keeps a merged node's name", async () => {
    const store = await opened();
    await store.write(TREE);
    await plant(store, [{ id: S_F, type: 'SYMBOL', name: 'f', data: { fqn: S_F } }]);
    await store.write(writeA(1));
    const { nodes } = await store.readAll();
    expect([A_MOD, A_F, S_F].map((id) => nodes.find((n) => n.id === id)?.name)).toEqual([
      'a',
      'f',
      'f',
    ]);
  });

  it("leaves another file's duplicate edges as they are (INV-12)", async () => {
    const store = await seeded();
    const twin: GraphEdge = { source: B_CALL, target: S_B, type: 'TARGETS' };
    const twins = async (): Promise<unknown[]> =>
      (await store.readAll()).edges.filter((x) => x.type === 'TARGETS');
    // The GraphSink half concatenates edges (stop-list 50), so both land.
    await plant(store, [], [twin, twin]);
    expect(await twins()).toEqual([twin, twin]);
    await store.write(writeA(2, REV_A2));
    expect(await twins()).toEqual([twin, twin]);
  });
});

// L5f (decision 328b; C-STORE INV-26 as amended): the FILE's syntax_error follows the last write.
// A ready replace-file leaves it equal to its FILE row's (removed when the row has none); an error
// replace-file removes it; revision-unchanged also needs the stored syntax_error to equal the op's
// (absent and null both absent). Expected values from the L5f spec, R5.
const fileData = async (store: MemoryStore): Promise<Record<string, unknown> | undefined> =>
  (await store.readAll()).nodes.find((n) => n.id === makeNodeId({ form: 'file', path: wp('a.py') }))
    ?.data;
const writeAWith = (seq: number, rev: string, extra: Properties): WriteOp =>
  replace(
    'a.py',
    seq,
    rev,
    [...aCode(rev), codeHalf('a.py', { interface_hash: 'i1', loc: 3, ...extra })],
    A_EDGES,
  );
const errorA = (seq: number): WriteOp =>
  replace('a.py', seq, REV_A, [codeHalf('a.py', { status: 'error', error_reason: 'r1' })]);

describe('MemoryStore replace-file: FILE.syntax_error (L5f, R5)', () => {
  it('a ready replace-file sets it from its FILE row', async () => {
    // A guard: the merge already copies a code-owned FILE property; it pins that the write keeps it.
    const store = await opened();
    await store.write(TREE);
    expect((await store.write(writeAWith(1, REV_A, { syntax_error: '2:4 error' }))).applied).toBe(
      true,
    );
    expect((await fileData(store))?.['syntax_error']).toBe('2:4 error');
  });

  it('a later ready replace-file whose FILE row has none removes it', async () => {
    const store = await opened();
    await store.write(TREE);
    await store.write(writeAWith(1, REV_A, { syntax_error: '2:4 error' }));
    expect((await store.write(writeAWith(2, REV_A2, {}))).applied).toBe(true);
    const data = await fileData(store);
    expect([data?.['status'], data?.['loc'], data !== undefined && 'syntax_error' in data]).toEqual(
      ['ready', 3, false],
    );
  });

  it('a later ready replace-file with another value replaces it', async () => {
    const store = await opened();
    await store.write(TREE);
    await store.write(writeAWith(1, REV_A, { syntax_error: '2:4 error' }));
    await store.write(writeAWith(2, REV_A2, { syntax_error: '1:0 missing-token' }));
    expect((await fileData(store))?.['syntax_error']).toBe('1:0 missing-token');
  });

  it('an error replace-file removes it, as it removes interface_hash and loc', async () => {
    const store = await opened();
    await store.write(TREE);
    await store.write(writeAWith(1, REV_A, { syntax_error: '2:4 error' }));
    expect((await store.write(errorA(2))).applied).toBe(true);
    const data = await fileData(store);
    expect([
      data?.['status'],
      data?.['error_reason'],
      data !== undefined && 'loc' in data,
      data !== undefined && 'syntax_error' in data,
    ]).toEqual(['error', 'r1', false, false]);
  });

  it.each([
    [
      'damaged, then damaged elsewhere',
      { syntax_error: '2:4 error' },
      { syntax_error: '3:0 missing' },
      '3:0 missing',
    ],
    ['clean, then damaged', {}, { syntax_error: '2:4 error' }, '2:4 error'],
    ['damaged, then clean', { syntax_error: '2:4 error' }, {}, undefined],
    // D2 (controller decision 346e Q2): `misread` is one more syntax_error kind, written as any other.
    [
      'damaged, then misread',
      { syntax_error: '2:4 error' },
      { syntax_error: '2:22 misread' },
      '2:22 misread',
    ],
  ] as const)(
    'revision-unchanged is not taken when syntax_error differs (%s): the write applies',
    async (_name, first, second, after) => {
      const store = await opened();
      await store.write(TREE);
      await store.write(writeAWith(1, REV_A, first));
      expect((await store.write(writeAWith(2, REV_A, second))).applied).toBe(true);
      expect((await fileData(store))?.['syntax_error']).toBe(after);
    },
  );

  it.each([
    ['both damaged alike', { syntax_error: '2:4 error' }, { syntax_error: '2:4 error' }],
    ['stored absent, the op null', {}, { syntax_error: null }],
    // D2 (decision 346e Q2): a `misread` value is compared as any other.
    ['both misread alike', { syntax_error: '2:22 misread' }, { syntax_error: '2:22 misread' }],
  ] as const)(
    'revision-unchanged is taken when syntax_error is equal (%s)',
    async (_name, first, second) => {
      // A guard: today's revision-unchanged ignores syntax_error, so equal values must keep it.
      const store = await opened();
      await store.write(TREE);
      await store.write(writeAWith(1, REV_A, first));
      expect(await store.write(writeAWith(2, REV_A, second))).toEqual(
        notApplied({ reason: 'revision-unchanged', revision_id: REV_A }),
      );
    },
  );
});

describe('MemoryStore delete-file', () => {
  // Reworked for BMO-147 (was: every SYMBOL stays, decision 104). Acceptance 2: S_F, which b.py
  // still calls, stays with no definer, so identity-invariants reports b.py's CALLS (BMO-50 line 3).
  it('deletes the file-owned subgraph and the SYMBOL it leaves with no incoming edge; the FILE and a SYMBOL another file calls stay', async () => {
    const store = await seeded();
    const fileBefore = (await store.readFile(wp('a.py'))).nodes.find((n) => n.label === 'FILE');
    expect(await store.write(del('a.py', 9))).toEqual(sweeping(applied(0, 0, 3), [S_A]));
    expect(await store.readFile(wp('a.py'))).toEqual({ nodes: [fileBefore], edges: [] });
    expect((await store.nodeKeys('SYMBOL')).toSorted(order)).toEqual([S_F, S_B].toSorted(order));
    expect(edgeLines((await store.readFile(wp('pkg/b.py'))).edges)).toContain(
      `CALLS ${B_CALL} -> ${S_F}`,
    );
    // b.py's 4 code edges and the 3 HAS_ENTRY remain; 4 filesystem nodes, b.py's 3, and S_F.
    expect(await store.stats()).toMatchObject({ nodeCount: 8, edgeCount: 7 });
    expect((await store.inspect()).highWaterSeq).toBe(-1);
    expect((await store.fileStates()).find((s) => s.file === 'a.py')).toEqual({
      file: 'a.py',
      seq: 9,
      revision_id: REV_A,
      nodeCount: 0,
    });
    expect(store.auditLog().at(-1)).toEqual({
      at: 7,
      scope: { kind: 'file', file: 'a.py' },
      nodesDeleted: 3,
      calledBy: 'delete-file',
    });
  });

  it('needs no FILE: it clears the code nodes a removed FILE left behind', async () => {
    const store = await opened();
    await store.write(TREE);
    await store.write(writeA(1));
    // merge-filesystem removes the FILE only; the engine follows with delete-file (decision 101).
    await store.write(mergeFiles([], ['a.py']));
    expect(await store.nodeKeys('MODULE')).toEqual([A_MOD]);
    // Reworked for BMO-147: its two SYMBOLs lose their DEFINES and go with it.
    expect(await store.write(del('a.py', 2))).toEqual(sweeping(applied(0, 0, 4), [S_A, S_F]));
    expect(await store.nodeKeys('MODULE')).toEqual([]);
    expect(await store.write(del('never.py', 0))).toEqual(applied(0, 0, 0));
    expect(store.auditLog().at(-1)).toEqual({
      at: 7,
      scope: { kind: 'file', file: 'never.py' },
      nodesDeleted: 0,
      calledBy: 'delete-file',
    });
  });
});

// ── the orphan sweep (owner decision 2026-11-29, BMO-147; C-STORE INV-25). Expected values come from
// sweepOrphanSymbols' and writeFileOp's doc comments and the owner's two cases: (1) a SYMBOL only the
// written file defined and nothing else reaches, (2) a SYMBOL whose last incoming edge the write
// removed. A SYMBOL another file still reaches stays. ──
const symNode = (id: string): GraphNode => ({ id, type: 'SYMBOL', data: { fqn: id } });
const bare = (id: string, type: string): GraphNode => ({ id, type });
const arc = (source: string, type: string | undefined, target: string): GraphEdge => ({
  source,
  target,
  ...(type === undefined ? {} : { type }),
});

/**
 * The call boundary (BMO-153, controller decision 167): sweepOrphanSymbols now changes an indexed
 * graph in place, so each case builds one from its nodes and edges and reads the payload back.
 */
function sweep(
  nodes: readonly GraphNode[],
  edges: readonly GraphEdge[],
  candidates: Iterable<string>,
): { nodes: readonly GraphNode[]; edges: readonly GraphEdge[]; removed: readonly string[] } {
  const graph = createIndexedGraph({ seq: -1, nodes, edges });
  const removed = sweepOrphanSymbols(graph, candidates);
  const after = graph.payload();
  return { nodes: after.nodes, edges: after.edges, removed };
}

describe('sweepOrphanSymbols (BMO-147)', () => {
  const MOD_N = bare('file:m.py:MODULE:$root', 'MODULE');
  const METH_N = bare('file:m.py:METHOD:x', 'METHOD');
  const TAG_N = bare('deprecated', 'TAG');
  // Code-unit order puts UP ('B') before LO ('a'); insertion and locale order put LO first.
  const LO = '`m.py`/a().';
  const UP = '`m.py`/B().';
  const KEEP = '`m.py`/k().';
  const DEF = arc(MOD_N.id, 'DEFINES', KEEP);
  const TAGGED = arc(LO, 'TAGGED_BY', TAG_N.id);
  const ALIAS = arc(UP, 'ALIAS_OF', KEEP);
  const NODES = [MOD_N, symNode(LO), symNode(KEEP), symNode(UP), TAG_N, METH_N];
  const EDGES = [DEF, TAGGED, ALIAS];
  const CANDIDATES = [LO, UP, KEEP, TAG_N.id, METH_N.id, 'no-such-id'];
  const SWEPT = { nodes: [MOD_N, symNode(KEEP), TAG_N, METH_N], edges: [DEF], removed: [UP, LO] };

  it('removes each candidate SYMBOL no edge targets, with every edge it ends; sorted by code unit', () => {
    expect(sweep(NODES, EDGES, CANDIDATES)).toStrictEqual(SWEPT);
  });

  it.each([
    ['DEFINES'],
    ['CALLS'],
    ['IMPORTS'],
    ['INHERITS_FROM'],
    ['ALIAS_OF'],
    ['NOT_IN_SCHEMA'],
    [undefined],
  ] as const)('keeps a candidate an edge of type %s targets', (type) => {
    const nodes = [METH_N, symNode(KEEP)];
    const edges = [arc(METH_N.id, type, KEEP)];
    expect(sweep(nodes, edges, [KEEP])).toStrictEqual({ nodes, edges, removed: [] });
  });

  it('never looks at a SYMBOL that is not a candidate: the sweep is local', () => {
    const nodes = [symNode(LO), symNode(UP)];
    expect(sweep(nodes, [], [UP])).toStrictEqual({
      nodes: [symNode(LO)],
      edges: [],
      removed: [UP],
    });
  });

  // Sorted, the chain C1 -> C2 -> C3 reads C2, C3, C1.
  const C1 = '`c.py`/';
  const C2 = '`a.py`/';
  const C3 = '`b.py`/';
  const A12 = arc(C1, 'ALIAS_OF', C2);
  const A23 = arc(C2, 'ALIAS_OF', C3);
  const CHAIN = [symNode(C1), symNode(C2), symNode(C3), METH_N];

  it('follows the edges a removed SYMBOL started: a chain only it reached goes whole', () => {
    expect(sweep(CHAIN, [A12, A23], [C1])).toStrictEqual({
      nodes: [METH_N],
      edges: [],
      removed: [C2, C3, C1],
    });
  });

  // Round two (review R2): the fixpoint follows an edge of any type, not ALIAS_OF alone.
  it('follows an edge of any type a removed SYMBOL started, an untyped one included', () => {
    const byCall = arc(C1, 'CALLS', C2);
    const untyped = arc(C2, undefined, C3);
    expect(sweep(CHAIN, [byCall, untyped], [C1])).toStrictEqual({
      nodes: [METH_N],
      edges: [],
      removed: [C2, C3, C1],
    });
  });

  // Round two (review R3): a SYMBOL that is a candidate and is reached again is removed once.
  it('lists a SYMBOL once when it is both a candidate and reached through the chain', () => {
    expect(sweep(CHAIN, [A12, A23], [C1, C2, C3])).toStrictEqual({
      nodes: [METH_N],
      edges: [],
      removed: [C2, C3, C1],
    });
  });

  it('stops at a SYMBOL another edge still targets', () => {
    const intoEnd = arc(METH_N.id, 'CALLS', C3);
    expect(sweep(CHAIN, [A12, A23, intoEnd], [C1])).toStrictEqual({
      nodes: [symNode(C3), METH_N],
      edges: [intoEnd],
      removed: [C2, C1],
    });
    const intoMiddle = arc(METH_N.id, 'CALLS', C2);
    expect(sweep(CHAIN, [A12, A23, intoMiddle], [C1])).toStrictEqual({
      nodes: [symNode(C2), symNode(C3), METH_N],
      edges: [A23, intoMiddle],
      removed: [C1],
    });
  });

  // BMO-158 (controller decision 196): INV-25 as amended, the greatest fixpoint. D is what the
  // candidates reach over edges into SYMBOLs; a root is a SYMBOL of D with an edge in from outside D;
  // the SYMBOLs of D that no root reaches go, a cycle or a self-loop among them too.
  it('removes a cycle nothing outside it reaches', () => {
    const loop = [arc(C1, 'ALIAS_OF', C2), arc(C2, 'ALIAS_OF', C1)];
    expect(sweep([symNode(C1), symNode(C2), METH_N], loop, [C1])).toStrictEqual({
      nodes: [METH_N],
      edges: [],
      removed: [C2, C1],
    });
  });

  it('removes a self-loop nothing else reaches, with what it reaches', () => {
    const edges = [arc(C1, 'ALIAS_OF', C1), arc(C1, 'ALIAS_OF', C2)];
    expect(sweep([symNode(C1), symNode(C2), METH_N], edges, [C1])).toStrictEqual({
      nodes: [METH_N],
      edges: [],
      removed: [C2, C1],
    });
  });

  it('keeps a cycle an edge from outside it reaches, with all the cycle reaches', () => {
    const edges = [
      arc(C1, 'ALIAS_OF', C2),
      arc(C2, 'ALIAS_OF', C1),
      arc(C2, 'ALIAS_OF', C3),
      arc(METH_N.id, 'CALLS', C2),
    ];
    const nodes = [symNode(C1), symNode(C2), symNode(C3), METH_N];
    expect(sweep(nodes, edges, [C1])).toStrictEqual({ nodes, edges, removed: [] });
  });

  it('keeps what a SYMBOL outside the reach of the candidates holds, even one no edge reaches', () => {
    const held = arc(LO, 'ALIAS_OF', C2);
    const edges = [held, arc(C1, 'ALIAS_OF', C2)];
    expect(sweep([symNode(LO), symNode(C1), symNode(C2)], edges, [C1])).toStrictEqual({
      nodes: [symNode(LO), symNode(C2)],
      edges: [held],
      removed: [C1],
    });
  });

  // Round two (review 1.6): two parallel edges of one type as well.
  it('counts edges one by one: parallel edges from a removed SYMBOL into one SYMBOL hold nothing', () => {
    const twice = [arc(C1, 'ALIAS_OF', C2), arc(C1, 'ALIAS_OF', C2), arc(C1, 'CALLS', C2)];
    expect(sweep([symNode(C1), symNode(C2), METH_N], twice, [C1])).toStrictEqual({
      nodes: [METH_N],
      edges: [],
      removed: [C2, C1],
    });
  });

  // Round two (review 1.3, 1.4): D and Live follow an edge of any type, an untyped one included.
  it('keeps what a root reaches over edges of any type, an untyped one included', () => {
    const edges = [
      arc(C1, 'CALLS', C2),
      arc(C2, undefined, C3),
      arc(C3, 'CALLS', C1),
      arc(METH_N.id, 'CALLS', C2),
    ];
    const nodes = [symNode(C1), symNode(C2), symNode(C3), METH_N];
    expect(sweep(nodes, edges, [C1])).toStrictEqual({ nodes, edges, removed: [] });
  });

  it('removes a dead cycle of edges of any type, an untyped one included', () => {
    const loop = [arc(C1, 'CALLS', C2), arc(C2, undefined, C1)];
    expect(sweep([symNode(C1), symNode(C2), METH_N], loop, [C1])).toStrictEqual({
      nodes: [METH_N],
      edges: [],
      removed: [C2, C1],
    });
  });

  // Round two (review 1.5): D holds SYMBOLs only; an edge through a node that is no SYMBOL is no path.
  it('never reaches through a node that is no SYMBOL', () => {
    const intoMethod = arc(C1, 'ALIAS_OF', METH_N.id);
    const defines = arc(METH_N.id, 'DEFINES', C2);
    const nodes = [symNode(C1), METH_N, symNode(C2)];
    for (const candidates of [[C1], [C1, C2]]) {
      expect(sweep(nodes, [intoMethod, defines], candidates)).toStrictEqual({
        nodes: [METH_N, symNode(C2)],
        edges: [defines],
        removed: [C1],
      });
    }
  });

  // Round two (review 2.1): an edge from an id no node has is an edge from outside D.
  it('keeps a SYMBOL an edge from no node targets, with what it reaches', () => {
    const ghost = arc('no-such-id', 'CALLS', C2);
    const below = arc(C2, 'ALIAS_OF', C3);
    const nodes = [symNode(C1), symNode(C2), symNode(C3)];
    expect(sweep(nodes, [ghost, arc(C1, 'ALIAS_OF', C2), below], [C1])).toStrictEqual({
      nodes: [symNode(C2), symNode(C3)],
      edges: [ghost, below],
      removed: [C1],
    });
  });

  it("is the same whatever the candidates' order, form or repeats", () => {
    expect(sweep(NODES, EDGES, new Set(CANDIDATES.toReversed()))).toStrictEqual(SWEPT);
    expect(sweep(NODES, EDGES, [UP, LO, UP, LO])).toStrictEqual(SWEPT);
  });

  // Round two (BMO-153 review): a candidate checked while an edge still reached it is checked again
  // once that edge goes, and a SYMBOL two removed SYMBOLs reached goes once both edges are gone.
  it('removes a chain whatever order its candidates come in', () => {
    expect(sweep(CHAIN, [A12, A23], [C3, C2, C1])).toStrictEqual({
      nodes: [METH_N],
      edges: [],
      removed: [C2, C3, C1],
    });
  });

  it('removes a SYMBOL two removed SYMBOLs reached once both edges into it are gone', () => {
    const C4 = '`d.py`/';
    const nodes = [symNode(C1), symNode(C2), symNode(C3), symNode(C4)];
    const edges = [arc(C1, 'ALIAS_OF', C2), arc(C1, 'ALIAS_OF', C3), arc(C2, 'ALIAS_OF', C4)];
    const diamond = [...edges, arc(C3, 'ALIAS_OF', C4)];
    expect(sweep(nodes, diamond, [C1])).toStrictEqual({
      nodes: [],
      edges: [],
      removed: [C2, C3, C1, C4],
    });
  });

  it("leaves a caller's Set of candidates as it was", () => {
    const candidates = new Set(CANDIDATES.toReversed());
    expect(sweep(NODES, EDGES, candidates)).toStrictEqual(SWEPT);
    expect([...candidates]).toEqual(CANDIDATES.toReversed());
  });

  // After sabotage (#28): an id with a SYMBOL copy is a SYMBOL's, whatever its last copy is.
  it('removes every copy of a repeated id when one copy is a SYMBOL and no edge reaches it', () => {
    const tagCopy = bare(KEEP, 'TAG');
    expect(sweep([symNode(KEEP), tagCopy, METH_N], [], [KEEP])).toStrictEqual({
      nodes: [METH_N],
      edges: [],
      removed: [KEEP],
    });
  });

  // Round two (review 1.7): an id reached through an edge is a SYMBOL's when any copy of it is.
  it('reaches a repeated id whose last copy is no SYMBOL, and removes every copy', () => {
    const nodes = [symNode(C1), symNode(C2), bare(C2, 'TAG'), METH_N];
    expect(sweep(nodes, [arc(C1, 'ALIAS_OF', C2)], [C1])).toStrictEqual({
      nodes: [METH_N],
      edges: [],
      removed: [C2, C1],
    });
  });

  it('changes neither input and shares no array with them, even when it removes nothing', () => {
    const nodes = [...NODES];
    const edges = [...EDGES];
    deepFreeze(nodes);
    deepFreeze(edges);
    // Round two (review R4): the candidates are an input too.
    const candidates = [...CANDIDATES];
    deepFreeze(candidates);
    const swept = sweep(nodes, edges, candidates);
    expect(swept).toStrictEqual(SWEPT);
    expect(candidates).toEqual(CANDIDATES);
    const none = sweep(nodes, edges, []);
    expect(none).toStrictEqual({ nodes: NODES, edges: EDGES, removed: [] });
    expect([none.nodes === nodes, none.edges === edges]).toEqual([false, false]);
  });
});

describe('MemoryStore: the orphan sweep ends every applied write (BMO-147)', () => {
  const REV_B2 = 'b2'.repeat(32);
  // pkg/b.py without its CALL: nothing calls a.py's f any more.
  const B_QUIET: NodeRow[] = [
    code('MODULE', B_MOD, 'pkg/b.py', REV_B2, 'b'),
    sym(S_B, 'module'),
    codeHalf('pkg/b.py', { interface_hash: 'i3', loc: 1 }),
  ];
  const B_QUIET_EDGES = [
    e('DEFINES', MOD(B_MOD), SYM(S_B)),
    e('SOURCE_FILE', MOD(B_MOD), FILE('pkg/b.py')),
  ];
  const quietB = (seq: number): WriteOp => replace('pkg/b.py', seq, REV_B2, B_QUIET, B_QUIET_EDGES);
  // a.py without f: its MODULE and module SYMBOL only.
  const aWithoutF = (seq: number, rev: string, extra: readonly EdgeRow[] = []): WriteOp =>
    replace(
      'a.py',
      seq,
      rev,
      [code('MODULE', A_MOD, 'a.py', rev, 'a'), sym(S_A, 'module'), A_FILE_ROW],
      [e('DEFINES', MOD(A_MOD), SYM(S_A)), e('SOURCE_FILE', MOD(A_MOD), FILE('a.py')), ...extra],
    );

  it('case 2 by delete-file: the last edge into a SYMBOL goes with its file, and so does the SYMBOL', async () => {
    const store = await seeded();
    await store.write(del('a.py', 2));
    const audits = store.auditLog().length;
    // b.py's MODULE and CALL, its own S_B, and S_F, whose last incoming edge was b.py's CALLS.
    expect(await store.write(del('pkg/b.py', 2))).toEqual(sweeping(applied(0, 0, 4), [S_F, S_B]));
    expect(await store.nodeKeys('SYMBOL')).toEqual([]);
    // INV-3, INV-8 (controller note a): one statement and one audit entry, the sweep inside it.
    expect(store.auditLog().slice(audits)).toEqual([
      {
        at: 7,
        scope: { kind: 'file', file: 'pkg/b.py' },
        nodesDeleted: 4,
        calledBy: 'delete-file',
      },
    ]);
    expect(await store.stats()).toMatchObject({ nodeCount: 4, edgeCount: 3 });
  });

  // Round two (review R1): both ends of a removed edge are candidates, its source as much as its target.
  it("the source end of an edge the write removed is a candidate: a SYMBOL whose only edge ended on the file's node goes", async () => {
    const store = await seeded();
    const S_Z = '`z.py`/';
    await plant(store, [symNode(S_Z)], [{ source: S_Z, target: A_F, type: 'ALIAS_OF' }]);
    // a.py's MODULE and METHOD, S_A (its DEFINES gone) and S_Z (its one edge gone); S_F stays.
    expect(await store.write(del('a.py', 2))).toEqual(sweeping(applied(0, 0, 4), [S_A, S_Z]));
    expect((await store.nodeKeys('SYMBOL')).toSorted(order)).toEqual([S_F, S_B].toSorted(order));
  });

  it('case 2 by replace-file: a file that stops calling a SYMBOL nothing defines removes it', async () => {
    const store = await seeded();
    await store.write(del('a.py', 2));
    expect(await store.write(quietB(2))).toEqual(sweeping(applied(3, 2, 3), [S_F]));
    expect(await store.nodeKeys('SYMBOL')).toEqual([S_B]);
  });

  it('case 1 by replace-file: a SYMBOL only the file defined, that nothing else reaches, goes', async () => {
    const store = await seeded();
    // f keeps a.py's DEFINES, so b.py's write removes nothing.
    expect(await store.write(quietB(2))).toEqual(applied(3, 2, 2));
    expect(await store.write(aWithoutF(2, REV_A2))).toEqual(sweeping(applied(3, 2, 3), [S_F]));
    expect((await store.nodeKeys('SYMBOL')).toSorted(order)).toEqual([S_A, S_B].toSorted(order));
  });

  it("a SYMBOL row the op writes that no edge reaches is not kept; one another file's edge reaches is merged", async () => {
    const store = await seeded();
    const S_X = '`a.py`/x.';
    const rows = [...aRows(REV_A2), sym(S_X, 'variable'), sym(S_B, 'namespace')];
    // Seven rows written; a.py's MODULE and METHOD deleted, and S_X, which the op wrote, swept.
    expect(await store.write(replace('a.py', 2, REV_A2, rows, A_EDGES))).toEqual(
      sweeping(applied(7, 4, 3), [S_X]),
    );
    const symbols = (await store.readAll()).nodes.filter((n) => n.type === 'SYMBOL');
    expect(symbols.map((n) => `${n.id} ${String(n.data?.['kind'])}`).toSorted(order)).toEqual(
      [`${S_A} module`, `${S_F} function`, `${S_B} namespace`].toSorted(order),
    );
  });

  it('only a SYMBOL is swept: a TAG the write leaves with no incoming edge stays', async () => {
    const store = await seeded();
    const A_CALL = 'file:a.py:CALL:$root:0';
    const tag: NodeRow = { label: 'TAG', key: 'lonely', properties: { name: 'lonely' } };
    await store.write(
      replace(
        'a.py',
        2,
        REV_A2,
        [...aRows(REV_A2), code('CALL', A_CALL, 'a.py', REV_A2, 'h'), tag],
        [...A_EDGES, e('TAGGED_BY', CALL(A_CALL), ['TAG', 'lonely'])],
      ),
    );
    expect(await store.write(writeA(3))).toEqual(applied(5, 4, 3));
    expect(await store.nodeKeys('TAG')).toEqual(['lonely']);
    expect((await store.readAll()).edges.filter((x) => x.type === 'TAGGED_BY')).toEqual([]);
  });

  it('a write that is not applied sweeps nothing: stale-seq and revision-unchanged', async () => {
    const store = await seeded();
    await store.write(quietB(2));
    const before = await graphAndAudit(store);
    expect(await store.write(aWithoutF(1, REV_A2))).toEqual(
      notApplied({ reason: 'stale-seq', current: 1 }),
    );
    expect(await store.write(del('a.py', 1))).toEqual(
      notApplied({ reason: 'stale-seq', current: 1 }),
    );
    // The code tier's last revision with no resolve edge on either side (decision 138).
    expect(await store.write(aWithoutF(2, REV_A))).toEqual(
      notApplied({ reason: 'revision-unchanged', revision_id: REV_A }),
    );
    expect(await graphAndAudit(store)).toEqual(before);
    expect(await store.nodeKeys('SYMBOL')).toContain(S_F);
  });

  it('a write that throws sweeps nothing (INV-20)', async () => {
    const store = await seeded();
    await store.write(quietB(2));
    const before = await everything(store);
    // An edge onto b.py's MODULE (quietB left b.py no CALL): OWNERSHIP_VIOLATION, after the rows.
    const onto = e('DECLARES', MOD(A_MOD), MOD(B_MOD));
    expect(await rejection(store.write(aWithoutF(2, REV_A2, [onto])))).toBe(O);
    expect(await everything(store)).toEqual(before);
  });

  it('follows ALIAS_OF: a SYMBOL only an orphan reached goes in the same write', async () => {
    const store = await seeded();
    const S_Z = '`0.py`/z.';
    await store.write(
      replace(
        'a.py',
        2,
        REV_A2,
        [...aRows(REV_A2), sym(S_Z, 'variable')],
        [...A_EDGES, e('ALIAS_OF', SYM(S_A), SYM(S_Z))],
      ),
    );
    expect(await store.nodeKeys('SYMBOL')).toContain(S_Z);
    // a.py's MODULE and METHOD, S_A (its DEFINES gone), then S_Z (S_A's ALIAS_OF gone); S_F stays.
    expect(await store.write(del('a.py', 3))).toEqual(sweeping(applied(0, 0, 4), [S_Z, S_A]));
    expect((await store.nodeKeys('SYMBOL')).toSorted(order)).toEqual([S_F, S_B].toSorted(order));
  });
});

describe('toWriteOp into MemoryStore', () => {
  const REV = 'c9'.repeat(32);
  const MAIN_MOD = 'file:main.py:MODULE:$root';
  // Rung 01 as the extractor hands it over: the store accepts what toWriteOp builds.
  const extracted: Parameters<typeof toWriteOp>[0] = {
    path: wp('main.py'),
    grammarId: 'python',
    revision_id: REV,
    nodes: [
      {
        label: 'MODULE',
        id: MAIN_MOD,
        file: wp('main.py'),
        revision_id: REV,
        tier: 'structural',
        range: { startRow: 0, startColumn: 0, endRow: 0, endColumn: 0 },
        properties: { name: 'main', status: 'ready' },
      },
    ],
    symbols: [
      { fqn: '`main.py`/', origin: 'local', language: 'python', properties: { kind: 'module' } },
    ],
    edges: [
      {
        type: 'DEFINES',
        from: { by: 'id', label: 'MODULE', key: MAIN_MOD },
        to: { by: 'fqn', label: 'SYMBOL', key: '`main.py`/' },
        properties: {},
      },
    ],
    refSites: [],
    stats: { astNodesVisited: 1, structuralNodes: 1, expressionNodes: 0, lineCount: 0 },
    elementDigest: 'fnv1a32:00c0ffee',
    interfaceHash: 'e5'.repeat(32),
  };

  it('writes what toWriteOp builds, plus the engine-attached SOURCE_FILE', async () => {
    const store = await opened();
    await store.write(mergeFiles([fsFile('main.py', REV)]));
    const op = toWriteOp(extracted, [], 4, BUILD);
    const sourceFile = e('SOURCE_FILE', MOD(MAIN_MOD), FILE('main.py'));
    expect(await store.write({ ...op, edges: [...op.edges, sourceFile] })).toEqual(
      applied(3, 2, 0),
    );
    const { nodes, edges } = await store.readFile(wp('main.py'));
    expect(byKey(nodes)).toEqual([
      {
        label: 'MODULE',
        key: MAIN_MOD,
        properties: {
          name: 'main',
          status: 'ready',
          file: 'main.py',
          revision_id: REV,
          range: '1:0-1:0',
        },
      },
      {
        label: 'FILE',
        key: 'main.py',
        properties: {
          ...fsFile('main.py', REV).properties,
          interface_hash: 'e5'.repeat(32),
          loc: 0,
          status: 'ready',
          version: 1,
          extract_build: BUILD,
        },
      },
    ]);
    expect(edgeLines(edges)).toEqual([
      `DEFINES ${MAIN_MOD} -> \`main.py\`/`,
      `SOURCE_FILE ${MAIN_MOD} -> main.py`,
    ]);
    expect(await store.nodeKeys('SYMBOL')).toEqual(['`main.py`/']);
    expect(await store.fileStates()).toEqual([
      { file: 'main.py', seq: 4, revision_id: REV, nodeCount: 1 },
    ]);
  });
});

// ── BMO-153 (controller decision 167): the store holds an indexed graph and a write changes it in
// place. Expected values come from writeFileOp's doc comment: its "Order" paragraph and INV-20 ("every
// check and every clone runs before the graph changes"). The seeded order is TREE's two directories
// and two FILEs, then a.py's MODULE, METHOD f, SYMBOLs a and f, then b.py's MODULE, CALL and SYMBOL. ──
const line = (edge: GraphEdge): string => `${edge.type ?? '-'} ${edge.source} -> ${edge.target}`;

describe('MemoryStore replace-file on the indexed graph (BMO-153)', () => {
  const DIR_ROOT = makeNodeId({ form: 'directory', path: wp('.') });
  const DIR_PKG = makeNodeId({ form: 'directory', path: wp('pkg') });
  const FILE_A = makeNodeId({ form: 'file', path: wp('a.py') });
  const FILE_B = makeNodeId({ form: 'file', path: wp('pkg/b.py') });
  const HAS = [`HAS_ENTRY ${DIR_ROOT} -> ${DIR_PKG}`, `HAS_ENTRY ${DIR_ROOT} -> ${FILE_A}`];
  const B_LINES = [
    `HAS_ENTRY ${DIR_PKG} -> ${FILE_B}`,
    `DEFINES ${B_MOD} -> ${S_B}`,
    `IN_SCOPE ${B_CALL} -> ${B_MOD}`,
    `CALLS ${B_CALL} -> ${S_F}`,
    `SOURCE_FILE ${B_MOD} -> ${FILE_B}`,
  ];
  // Rows out of the seeded order: SYMBOL f first, the file-owned rows between the SYMBOLs.
  const rowsAt = (rev: string): NodeRow[] => [
    sym(S_F, 'function'),
    code('METHOD', A_F, 'a.py', rev, 'f'),
    code('MODULE', A_MOD, 'a.py', rev, 'a'),
    sym(S_A, 'module'),
    A_FILE_ROW,
  ];
  const SRC_A = e('SOURCE_FILE', MOD(A_MOD), FILE('a.py'));
  const DEF_F = e('DEFINES', METHOD(A_F), SYM(S_F));
  const DEF_A = e('DEFINES', MOD(A_MOD), SYM(S_A));

  it('keeps a held row in its place, appends the rest in row order, and merges an edge in place', async () => {
    const store = await seeded();
    const first = [alias({ via: 'x' }), SRC_A, DEF_F, A_DECLARES, DEF_A];
    expect(await store.write(replace('a.py', 2, REV_A2, rowsAt(REV_A2), first))).toEqual(
      applied(5, 5, 2),
    );
    const graph = await store.readAll();
    expect(graph.nodes.map((node) => node.id)).toEqual([
      DIR_ROOT,
      DIR_PKG,
      FILE_A,
      FILE_B,
      S_A,
      S_F,
      B_MOD,
      B_CALL,
      S_B,
      A_F,
      A_MOD,
    ]);
    expect(graph.edges.map(line)).toEqual([
      ...HAS,
      ...B_LINES,
      `ALIAS_OF ${S_A} -> ${S_B}`,
      `SOURCE_FILE ${A_MOD} -> ${FILE_A}`,
      `DEFINES ${A_F} -> ${S_F}`,
      `DECLARES ${A_MOD} -> ${A_F}`,
      `DEFINES ${A_MOD} -> ${S_A}`,
    ]);

    // The ALIAS_OF is not the file's: it stays in its place and takes the merged data.
    const second = [DEF_A, alias({ weight: 2 }), A_DECLARES, DEF_F, SRC_A];
    expect(await store.write(replace('a.py', 3, REV_A, rowsAt(REV_A), second))).toEqual(
      applied(5, 5, 2),
    );
    const after = await store.readAll();
    expect(after.nodes.map((node) => node.id)).toEqual([
      DIR_ROOT,
      DIR_PKG,
      FILE_A,
      FILE_B,
      S_A,
      S_F,
      B_MOD,
      B_CALL,
      S_B,
      A_F,
      A_MOD,
    ]);
    expect(after.edges.map(line)).toEqual([
      ...HAS,
      ...B_LINES,
      `ALIAS_OF ${S_A} -> ${S_B}`,
      `DEFINES ${A_MOD} -> ${S_A}`,
      `DECLARES ${A_MOD} -> ${A_F}`,
      `DEFINES ${A_F} -> ${S_F}`,
      `SOURCE_FILE ${A_MOD} -> ${FILE_A}`,
    ]);
    expect(after.edges.find((edge) => edge.type === 'ALIAS_OF')?.data).toEqual({
      via: 'x',
      weight: 2,
    });
  });

  it('a rejection after an edge that would merge onto a held edge leaves that edge as it was', async () => {
    const store = await seeded();
    await store.write(
      replace('a.py', 2, REV_A2, rowsAt(REV_A2), [...A_EDGES, alias({ via: 'x' })]),
    );
    const before = await everything(store);
    const dangling = e('DEFINES', METHOD(A_F), SYM('`zz.py`/gone().'));
    const torn = replace('a.py', 3, REV_A, rowsAt(REV_A), [
      alias({ via: 'y' }),
      ...A_EDGES,
      dangling,
    ]);
    expect(await rejection(store.write(torn))).toBe('WRITE_SHAPE_VIOLATION');
    expect(await everything(store)).toEqual(before);
  });

  it('a property value structuredClone refuses throws and changes nothing, on a row or an edge', async () => {
    const store = await seeded();
    const before = await everything(store);
    const unclonable: Properties = { via: 'y', call: () => 1 };
    const onEdge = replace('a.py', 2, REV_A2, ROWS2, [
      alias({ via: 'y' }),
      ...A_EDGES,
      alias(unclonable),
    ]);
    expect(await rejection(store.write(onEdge))).toBe('not a StoreError');
    expect(await everything(store)).toEqual(before);
    const onRow = replace('a.py', 2, REV_A2, [
      ...ROWS2,
      { ...sym(S_G, 'function'), properties: { fqn: S_G, call: () => 1 } },
    ]);
    expect(await rejection(store.write(onRow))).toBe('not a StoreError');
    expect(await everything(store)).toEqual(before);
    // A symbol is no primitive structuredClone copies: it is refused like a function.
    const symbolRow = replace('a.py', 2, REV_A2, [
      ...ROWS2,
      { ...sym(S_G, 'function'), properties: { fqn: S_G, tag: Symbol('tag') } },
    ]);
    expect(await rejection(store.write(symbolRow))).toBe('not a StoreError');
    expect(await everything(store)).toEqual(before);
    // None took the seq.
    expect((await store.write(writeA(2, REV_A2))).applied).toBe(true);
  });

  it('checks a dangling edge before a later edge refused for its value, and a row before an edge', async () => {
    const store = await seeded();
    const before = await everything(store);
    const unclonable = alias({ call: () => 1 });
    const dangling = e('DEFINES', METHOD(A_F), SYM('`zz.py`/gone().'));
    expect(await rejection(store.write(aOp(ROWS2, [dangling, unclonable])))).toBe(
      'WRITE_SHAPE_VIOLATION',
    );
    expect(await rejection(store.write(aOp(ROWS2, [unclonable, dangling])))).toBe(
      'not a StoreError',
    );
    const badRow = { ...sym(S_G, 'function'), properties: { fqn: S_G, call: () => 1 } };
    expect(await rejection(store.write(aOp([...ROWS2, badRow], [dangling])))).toBe(
      'not a StoreError',
    );
    expect(await everything(store)).toEqual(before);
  });

  // Round two (BMO-153 review): the named gaps.
  it("refuses a row another file's node holds when the file has nodes, before cloning a row", async () => {
    const store = await seeded();
    const ghost = 'file:a.py:METHOD:ghost';
    await plant(store, [
      { id: ghost, type: 'METHOD', data: { file: 'pkg/b.py', revision_id: REV_B } },
    ]);
    const before = await everything(store);
    const unclonable = { ...sym(S_G, 'function'), properties: { fqn: S_G, call: () => 1 } };
    const op = aOp([unclonable, ...ROWS2, code('METHOD', ghost, 'a.py', REV_A2, 'g')]);
    expect(await rejection(store.write(op))).toBe('OWNERSHIP_VIOLATION');
    expect(await everything(store)).toEqual(before);
  });

  it('merges an edge row onto the first of two held edges of its triple and leaves the second', async () => {
    const store = await seeded();
    await plant(
      store,
      [],
      [
        { source: S_A, target: S_B, type: 'ALIAS_OF', data: { via: 'p' } },
        { source: S_A, target: S_B, type: 'ALIAS_OF', data: { via: 'q' } },
      ],
    );
    expect((await store.write(aOp(ROWS2, [...A_EDGES, alias({ weight: 2 })]))).applied).toBe(true);
    const aliases = (await store.readAll()).edges.filter((edge) => edge.type === 'ALIAS_OF');
    expect(aliases).toEqual([
      { source: S_A, target: S_B, type: 'ALIAS_OF', data: { via: 'p', weight: 2 } },
      { source: S_A, target: S_B, type: 'ALIAS_OF', data: { via: 'q' } },
    ]);
  });

  it("takes a FILE endpoint by the FILE's node id, in the write and in revision-unchanged", async () => {
    const store = await seeded();
    const IMPORT_ROW = code('IMPORT', 'file:a.py:IMPORT:$root:0', 'a.py', REV_A2, 'b');
    const into = e('IMPORTS', ['IMPORT', IMPORT_ROW.key], FILE('a.py'), { status: 'resolved' });
    const withImport = (seq: number): WriteOp =>
      replace('a.py', seq, REV_A2, [...ROWS2, IMPORT_ROW], [...A_EDGES, into]);
    expect((await store.write(withImport(2))).applied).toBe(true);
    // The stored IMPORTS starts at the file's IMPORT and ends at the FILE's id, as the op's does.
    expect(await store.write(withImport(3))).toEqual(
      notApplied({ reason: 'revision-unchanged', revision_id: REV_A2 }),
    );
    // A CALLS from the FILE is the op's resolve edge but no stored one (its source is no node of
    // the file-owned subgraph), so a replay of it is written again.
    const fromFile = (seq: number): WriteOp =>
      replace('a.py', seq, REV_A, ROWS2, [...A_EDGES, e('CALLS', FILE('a.py'), SYM(S_F))]);
    expect(await store.write(fromFile(4))).toEqual(applied(5, 5, 3));
    expect((await store.readAll()).edges.map(line)).toContain(`CALLS ${FILE_A} -> ${S_F}`);
    expect(await store.write(fromFile(5))).toEqual(applied(5, 5, 2));
  });

  it('refuses a replace-file whose file id holds a node that is not a FILE', async () => {
    const store = await seeded();
    const zz = makeNodeId({ form: 'file', path: wp('zz.py') });
    await plant(store, [{ id: zz, type: 'TAG', data: { name: 'zz' } }]);
    const before = await everything(store);
    expect(await rejection(store.write(replace('zz.py', 0, REV_A2, [])))).toBe(
      'WRITE_SHAPE_VIOLATION',
    );
    expect(await everything(store)).toEqual(before);
  });

  // After sabotage (#31): an edge row into one of the file's own nodes never merges onto the held
  // edge of its triple, which the write deletes with that node: it is written anew, at the end.
  it("writes an edge into the file's own node anew, though a held edge of its triple existed", async () => {
    const store = await seeded();
    const into = (properties: Properties): EdgeRow => e('CALLS', SYM(S_A), METHOD(A_F), properties);
    expect(
      (await store.write(aOp(ROWS2, [...A_EDGES, into({ status: 'resolved' })]))).applied,
    ).toBe(true);
    const again = replace('a.py', 3, REV_A, ROWS2, [...A_EDGES, into({ weight: 2 })]);
    expect((await store.write(again)).applied).toBe(true);
    const { edges } = await store.readAll();
    const written = { source: S_A, target: A_F, type: 'CALLS', data: { weight: 2 } };
    expect([
      edges.filter((edge) => edge.source === S_A && edge.type === 'CALLS'),
      edges.at(-1),
    ]).toEqual([[written], written]);
  });

  // After sabotage (#26): with two copies of one of the file's nodes, the last copy's carrier is the
  // stored one (the map is built in node order).
  it("reads the carrier of the last copy when a snapshot repeats one of the file's nodes", async () => {
    const store = await seeded();
    const IMPORT_ID = 'file:a.py:IMPORT:$root:0';
    const importRow = (status: string): NodeRow => ({
      label: 'IMPORT',
      key: IMPORT_ID,
      properties: { file: 'a.py', revision_id: REV_A2, resolution_status: status },
    });
    expect((await store.write(aOp([...ROWS2, importRow('x')]))).applied).toBe(true);
    const graph = await store.readAll();
    const held = graph.nodes.find((node) => node.id === IMPORT_ID);
    if (held === undefined) throw new Error('test bug: no IMPORT');
    const seq = graph.seq + 1;
    const copy = { ...held, data: { ...held.data, resolution_status: 'y' } };
    await store.onSnapshot(
      { ...graph, seq, nodes: [...graph.nodes, copy] },
      { seq, cause: 'resync' },
    );
    const replay = replace('a.py', 3, REV_A2, [...ROWS2, importRow('y')], A_EDGES);
    expect(await store.write(replay)).toEqual(
      notApplied({ reason: 'revision-unchanged', revision_id: REV_A2 }),
    );
  });
});

/** Adds nodes and edges through the GraphSink half, the way a code delta would. */
async function plant(
  store: MemoryStore,
  addedNodes: readonly GraphNode[],
  addedEdges: readonly GraphEdge[] = [],
): Promise<void> {
  const seq = (await store.inspect()).highWaterSeq + 1;
  const delta = makeDelta({
    seq,
    file: wp('a.py'),
    revision_id: REV_A,
    producer: 'code',
    addedNodes,
    addedEdges,
    removedNodeIds: [],
  });
  if (delta === undefined) throw new Error('test bug: nothing to plant');
  await store.onDelta(delta, { seq, cause: 'live', files: ['a.py'] });
}

function deepFreeze(value: unknown): void {
  if (typeof value === 'object' && value !== null) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
}
