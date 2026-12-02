// verifyGraphStoreContract (C-STORE conformance_suite; U5.1.3). REAL. One test per named defect a
// GraphStore can show. INV-24: MemoryStore and FalkorStore pass this identical suite. U5 runs it
// against FalkorStore (src/falkor/falkor-store.integration.test.ts) and, since sprint 72, against
// MemoryStore (packages/sink/src/memory-store.contract.test.ts).
//
// Expected values come from the C-STORE text (05-contracts.yaml: INV-3, 7, 8, 9, 11, 13, 14, 15, 20,
// 21, 25 and amendments F-1 / decision 98) and the hand-written expectations of MemoryStore's own
// suite (packages/sink/src/file-writes.test.ts, memory-graph-store.test.ts), never from running a
// store. Receipt node/edge WRITE counts are not pinned: C-STORE says they come "from the server's
// reply", which may count a MERGE that matched differently from MemoryStore. statementCount,
// applied, notApplied, nodesDeleted and removedSymbolIds are pinned.
//
// Rows carry every property the schema requires (cardinality 'one'), so a FalkorStore harness can
// end each test with schema conformance.

import type { EdgeType, NodeLabel, WorkspacePath } from '@cpg/model';
import { isWorkspacePath } from '@cpg/model';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type {
  EdgeRow,
  FileState,
  GraphStore,
  NodeRow,
  Properties,
  WriteOp,
  WriteReceipt,
} from '../../src/contract';
import { storeErrorCode } from '../../src/error';

export interface GraphStoreHarness {
  /** A fresh, empty, unopened store. The suite opens it. */
  readonly store: GraphStore;
  /**
   * The stored properties of one node, or undefined when absent. INV-11 needs a SYMBOL's
   * properties, which the GraphStore surface does not read (readFile returns file-owned nodes).
   */
  readNode(label: NodeLabel, key: string): Promise<Properties | undefined>;
  /** Runs after each test, before teardown (FalkorStore: schema conformance + graph invariants). */
  verify?(): Promise<void>;
  /** Closes the store and releases what the harness made. */
  teardown(): Promise<void>;
}

export interface GraphStoreContractOptions {
  /** Report every test skipped (e.g. the FalkorDB harness is down). */
  readonly skip?: boolean;
}

// ── fixtures ──

function wp(s: string): WorkspacePath {
  if (!isWorkspacePath(s)) throw new Error(`not a WorkspacePath: ${s}`);
  return s;
}
const base = (p: string): string => p.slice(p.lastIndexOf('/') + 1);
const REV_A = 'a1'.repeat(32);
const REV_A2 = 'a2'.repeat(32);
const REV_B = 'b1'.repeat(32);
const REV_B2 = 'b2'.repeat(32);
const RANGE = '1:0-3:0';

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
const link = (from: string, toLabel: NodeLabel, to: string): EdgeRow => ({
  type: 'HAS_ENTRY',
  fromLabel: 'DIRECTORY',
  fromKey: from,
  toLabel,
  toKey: to,
  properties: {},
});
const TREE: WriteOp = {
  kind: 'merge-filesystem',
  directories: [dirRow('.'), dirRow('pkg')],
  files: [fsFile('a.py', REV_A), fsFile('pkg/b.py', REV_B)],
  links: [
    link('.', 'DIRECTORY', 'pkg'),
    link('.', 'FILE', 'a.py'),
    link('pkg', 'FILE', 'pkg/b.py'),
  ],
  moves: [],
  removals: [],
};
const mergeFs = (over: Partial<Extract<WriteOp, { kind: 'merge-filesystem' }>>): WriteOp => ({
  kind: 'merge-filesystem',
  directories: [],
  files: [],
  links: [],
  moves: [],
  removals: [],
  ...over,
});

const common = (file: string, rev: string) => ({
  file,
  revision_id: rev,
  range: RANGE,
  status: 'ready',
});
const moduleRow = (id: string, file: string, rev: string, name: string): NodeRow => ({
  label: 'MODULE',
  key: id,
  properties: { name, ...common(file, rev) },
});
const methodRow = (
  id: string,
  file: string,
  rev: string,
  name: string,
  extra: Properties = {},
): NodeRow => ({
  label: 'METHOD',
  key: id,
  properties: {
    name,
    kind: 'function',
    signature: `${name}()`,
    params_count: 0,
    exported: true,
    async: false,
    ...common(file, rev),
    ...extra,
  },
});
const callRow = (id: string, file: string, rev: string, callee: string): NodeRow => ({
  label: 'CALL',
  key: id,
  properties: { callee_name: callee, args_count: 0, kind: 'call', ...common(file, rev) },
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
type End = readonly [NodeLabel, string];
const e = (
  type: EdgeType,
  [fromLabel, fromKey]: End,
  [toLabel, toKey]: End,
  properties: Properties = {},
): EdgeRow => ({
  type,
  fromLabel,
  fromKey,
  toLabel,
  toKey,
  properties,
});
type ReplaceOp = Extract<WriteOp, { kind: 'replace-file' }>;
const replace = (
  file: string,
  seq: number,
  rev: string,
  nodes: readonly NodeRow[],
  edges: readonly EdgeRow[] = [],
): ReplaceOp => ({ kind: 'replace-file', file: wp(file), seq, revision_id: rev, nodes, edges });
const del = (file: string, seq: number): WriteOp => ({ kind: 'delete-file', file: wp(file), seq });

const A_MOD = 'file:a.py:MODULE:$root';
const A_F = 'file:a.py:METHOD:f';
const A_G = 'file:a.py:METHOD:g';
const S_A = '`a.py`/';
const S_F = '`a.py`/f().';
const B_MOD = 'file:pkg/b.py:MODULE:$root';
const B_CALL = 'file:pkg/b.py:CALL:$root:0';
const S_B = '`pkg/b.py`/';
const S_H = '`pkg/b.py`/h().';
const S_Z = '`0.py`/z.';
// INV-25 sweep fixtures (sprint 70): SYMBOLs that only ALIAS_OF edges reach. '`0' sorts before '`a'.
const S_Y = '`0.py`/y.';
const C1 = '`0.py`/c1.';
const C2 = '`0.py`/c2.';
const C3 = '`0.py`/c3.';
const D1 = '`0.py`/d1.';
const D2 = '`0.py`/d2.';
const J = '`0.py`/j.';
const E1 = '`0.py`/e1.';
const P = '`0.py`/p.';
const Q = '`0.py`/q.';
const L = '`0.py`/l.';
// Round two (review): code-unit order puts 'Z' before 'y' and 'z'; a locale order would not.
const S_UP = '`0.py`/Z.';
const K1 = '`0.py`/k1.';
const K2 = '`0.py`/k2.';
const K3 = '`0.py`/k3.';
const R1 = '`0.py`/r1.';
const R2 = '`0.py`/r2.';
const TAG_ROW: NodeRow = { label: 'TAG', key: 'source', properties: { name: 'source' } };
const MOD = (key: string): End => ['MODULE', key];
const METHOD = (key: string): End => ['METHOD', key];
const SYM = (key: string): End => ['SYMBOL', key];
const FILE = (key: string): End => ['FILE', key];
const CALL = (key: string): End => ['CALL', key];
const TAG = (key: string): End => ['TAG', key];
const alias = (from: string, to: string): EdgeRow => e('ALIAS_OF', SYM(from), SYM(to));
const symbols = (keys: readonly string[]): NodeRow[] => keys.map((k) => sym(k, 'variable'));

const aCode = (rev: string): NodeRow[] => [
  moduleRow(A_MOD, 'a.py', rev, 'a'),
  methodRow(A_F, 'a.py', rev, 'f'),
  sym(S_A, 'module'),
  sym(S_F, 'function'),
];
const A_FILE_ROW = codeHalf('a.py', { interface_hash: 'i1', loc: 3 });
const aRows = (rev: string): NodeRow[] => [...aCode(rev), A_FILE_ROW];
const A_EDGES: readonly EdgeRow[] = [
  e('DECLARES', MOD(A_MOD), METHOD(A_F)),
  e('DEFINES', MOD(A_MOD), SYM(S_A)),
  e('DEFINES', METHOD(A_F), SYM(S_F)),
  e('SOURCE_FILE', MOD(A_MOD), FILE('a.py')),
];
const writeA = (seq: number, rev = REV_A): WriteOp =>
  replace('a.py', seq, rev, aRows(rev), A_EDGES);

// b.py calls a.py's f through its SYMBOL: the only cross-file shape (L-03).
const B_ROWS: readonly NodeRow[] = [
  moduleRow(B_MOD, 'pkg/b.py', REV_B, 'b'),
  callRow(B_CALL, 'pkg/b.py', REV_B, 'f'),
  sym(S_B, 'module'),
  codeHalf('pkg/b.py', { interface_hash: 'i2', loc: 1 }),
];
const B_EDGES: readonly EdgeRow[] = [
  e('DEFINES', MOD(B_MOD), SYM(S_B)),
  e('IN_SCOPE', CALL(B_CALL), MOD(B_MOD)),
  e('CALLS', CALL(B_CALL), SYM(S_F), { status: 'resolved' }),
  e('SOURCE_FILE', MOD(B_MOD), FILE('pkg/b.py')),
];
const writeB = (seq: number): WriteOp => replace('pkg/b.py', seq, REV_B, B_ROWS, B_EDGES);
/** The suite's fixtures, for a tier-specific test (the torn-batch test) that builds on them. */
export const contractFixtures = {
  wp,
  REV_A,
  REV_A2,
  TREE,
  A_MOD,
  writeA,
  replace,
  moduleRow,
  methodRow,
  edge: e,
  MOD,
  METHOD,
  FILE,
  S_A,
  S_F,
  del,
  dirRow,
  fsFile,
  link,
  mergeFs,
  writeB,
  REV_B,
} as const;
const A_FILE_FS = {
  path: 'a.py',
  name: 'a.py',
  language: 'python',
  content_hash: REV_A,
  revision_id: REV_A,
};

/** INV-9's adversarial payloads: each must round-trip as data, never reach Cypher as text. */
const ADVERSARIAL_VALUES: readonly string[] = [
  "x'}) MATCH (n) DELETE n //",
  'x"}) DETACH DELETE n RETURN 1 //',
  '`) CREATE (:Evil {x: 1}) //',
  '$file',
  '{file: $file}',
  'line1\nline2\r\n\ttab \\ backslash \\\\',
  'CYPHER timeout=1 MATCH (n) RETURN n',
  'ünïcödé ✓ 𝔘𝔫𝔦',
  '',
];

const order = (a: string, b: string): number => Number(a > b) - Number(a < b);
const byKey = (rows: readonly NodeRow[]): NodeRow[] => rows.toSorted((x, y) => order(x.key, y.key));
const edgeLine = (r: EdgeRow): string => `${r.type} ${r.fromKey} -> ${r.toKey}`;
const edgeLines = (rows: readonly EdgeRow[]): string[] => rows.map(edgeLine).toSorted(order);
const sorted = (keys: readonly string[]): string[] => keys.toSorted(order);

/** A merge-filesystem removal's audit entry, as [scope, nodesDeleted, calledBy] (decision 178). */
const fileAudit = (file: string, n: number): unknown[] => [
  { kind: 'file', file },
  n,
  'merge-filesystem',
];
const subtreeAudit = (directory: string, n: number): unknown[] => [
  { kind: 'subtree', directory },
  n,
  'merge-filesystem',
];

async function rejection(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return 'resolved';
  } catch (error) {
    return storeErrorCode(error) ?? `not a StoreError: ${String(error)}`;
  }
}

/** A receipt that wrote nothing: not applied, no counts, no sweep. */
function expectNotApplied(receipt: WriteReceipt, notApplied: unknown): void {
  expect(receipt).toMatchObject({
    applied: false,
    notApplied,
    nodesWritten: 0,
    edgesWritten: 0,
    nodesDeleted: 0,
  });
  expect(receipt.removedSymbolIds).toBeUndefined();
}

/**
 * Registers the C-STORE GraphStore suite under `describe(name)`. `makeHarness` makes a fresh empty
 * store for each test.
 */
export function verifyGraphStoreContract(
  name: string,
  makeHarness: () => Promise<GraphStoreHarness>,
  options: GraphStoreContractOptions = {},
): void {
  describe.skipIf(options.skip === true)(`${name}: the C-STORE GraphStore contract`, () => {
    let h: GraphStoreHarness;
    let store: GraphStore;
    beforeEach(async () => {
      h = await makeHarness();
      store = h.store;
      await store.open();
    });
    afterEach(async () => {
      try {
        await h.verify?.();
      } finally {
        await h.teardown();
      }
    });
    const fileOf = async (path: string): Promise<NodeRow | undefined> =>
      (await store.readFile(wp(path))).nodes.find((n) => n.label === 'FILE');
    const stateOf = async (path: string): Promise<FileState | undefined> =>
      (await store.fileStates()).find((s) => s.file === path);
    /** TREE, then a.py at seq 1, then pkg/b.py at seq 1. */
    const seed = async (): Promise<void> => {
      await store.write(TREE);
      await store.write(writeA(1));
      await store.write(writeB(1));
    };

    it('declares the safe defaults: no graph drop, a 500k soft limit (INV-7, INV-21)', async () => {
      expect(store.capabilities).toMatchObject({ allowDropGraph: false, softLimitNodes: 500_000 });
      await store.write(TREE);
      expect((await store.stats()).beyondMeasuredScale).toBe(false);
    });

    it('replace-file and delete-file are each exactly ONE statement (INV-3)', async () => {
      await store.write(TREE);
      expect(await store.write(writeA(1))).toMatchObject({ applied: true, statementCount: 1 });
      expect(await store.write(writeB(1))).toMatchObject({ applied: true, statementCount: 1 });
      expect(await store.write(del('a.py', 2))).toMatchObject({ applied: true, statementCount: 1 });
    });

    it('reads its own writes on the same handle with no settling loop (INV-15)', async () => {
      await store.write(TREE);
      await store.write(writeA(3));
      // No wait, no retry: the very next call sees the write.
      const { nodes, edges } = await store.readFile(wp('a.py'));
      expect(byKey(nodes)).toEqual([
        {
          label: 'FILE',
          key: 'a.py',
          properties: { ...A_FILE_FS, interface_hash: 'i1', loc: 3, status: 'ready', version: 1 },
        },
        methodRow(A_F, 'a.py', REV_A, 'f'),
        moduleRow(A_MOD, 'a.py', REV_A, 'a'),
      ]);
      expect(edgeLines(edges)).toEqual([
        `DECLARES ${A_MOD} -> ${A_F}`,
        `DEFINES ${A_F} -> ${S_F}`,
        `DEFINES ${A_MOD} -> ${S_A}`,
        `SOURCE_FILE ${A_MOD} -> a.py`,
      ]);
      expect(sorted(await store.nodeKeys('SYMBOL'))).toEqual([S_A, S_F]);
      await store.write(
        replace(
          'a.py',
          4,
          REV_A2,
          [moduleRow(A_MOD, 'a.py', REV_A2, 'a'), methodRow(A_G, 'a.py', REV_A2, 'g')],
          [e('DECLARES', MOD(A_MOD), METHOD(A_G))],
        ),
      );
      expect(await store.nodeKeys('METHOD')).toEqual([A_G]);
    });

    it('answers a write at or below the file seq with stale-seq and changes nothing (INV-13)', async () => {
      await store.write(TREE);
      await store.write(writeA(5));
      const before = [await store.readFile(wp('a.py')), await store.fileStates(), store.auditLog()];
      const late = [
        await store.write(writeA(5, REV_A2)),
        await store.write(writeA(4, REV_A2)),
        await store.write(del('a.py', 5)),
        await store.write(writeA(5)),
      ];
      for (const receipt of late) expectNotApplied(receipt, { reason: 'stale-seq', current: 5 });
      expect([
        await store.readFile(wp('a.py')),
        await store.fileStates(),
        store.auditLog(),
      ]).toEqual(before);
      // The seq is per file: b.py's first write at a lower seq applies.
      expect((await store.write(writeB(2))).applied).toBe(true);
      // delete-file moves the seq too.
      await store.write(del('a.py', 8));
      expectNotApplied(await store.write(writeA(8, REV_A2)), { reason: 'stale-seq', current: 8 });
    });

    it('rejects a dangling edge with WRITE_SHAPE_VIOLATION and changes nothing (INV-20, INV-24)', async () => {
      // MemoryStore's reference behaviour (packages/sink/src/file-writes.ts): an edge whose endpoint
      // is neither a row of the op nor a node in the graph is a dangling edge, never dropped.
      await store.write(TREE);
      await store.write(writeA(1));
      const before = [await store.readFile(wp('a.py')), await store.fileStates(), store.auditLog()];
      const dangling = replace('a.py', 2, REV_A2, aRows(REV_A2), [
        ...A_EDGES,
        e('DEFINES', METHOD(A_F), SYM('`nowhere.py`/ghost().')),
      ]);
      expect(await rejection(store.write(dangling))).toBe('WRITE_SHAPE_VIOLATION');
      expect([
        await store.readFile(wp('a.py')),
        await store.fileStates(),
        store.auditLog(),
      ]).toEqual(before);
    });

    it('reads back the revision each tier wrote; fileStates and staleNodes follow it (INV-14)', async () => {
      await store.write(TREE);
      await store.write(writeA(1));
      const codeRevisions = async (): Promise<unknown[]> =>
        (await store.readFile(wp('a.py'))).nodes
          .filter((n) => n.label !== 'FILE')
          .map((n) => n.properties['revision_id']);
      expect(await codeRevisions()).toEqual([REV_A, REV_A]);
      expect(await store.fileStates()).toEqual([
        { file: 'a.py', seq: 1, revision_id: REV_A, nodeCount: 2 },
        { file: 'pkg/b.py', seq: -1, revision_id: REV_B, nodeCount: 0 },
      ]);
      // The disk moves on before the code tier does: both code nodes are stale, no SYMBOL is.
      await store.write(mergeFs({ files: [fsFile('a.py', REV_A2)] }));
      expect((await stateOf('a.py'))?.revision_id).toBe(REV_A2);
      expect((await store.staleNodes()).toSorted((x, y) => order(x.id, y.id))).toEqual([
        { id: A_F, file: 'a.py', node_revision: REV_A, file_revision: REV_A2 },
        { id: A_MOD, file: 'a.py', node_revision: REV_A, file_revision: REV_A2 },
      ]);
      await store.write(writeA(2, REV_A2));
      expect([await store.staleNodes(), await codeRevisions()]).toEqual([[], [REV_A2, REV_A2]]);
      // F-1 / decision 98: an unchanged code revision is a reported no-op; its seq still counts.
      expectNotApplied(await store.write(writeA(3, REV_A2)), {
        reason: 'revision-unchanged',
        revision_id: REV_A2,
      });
      expect((await stateOf('a.py'))?.seq).toBe(3);
    });

    it('bumps FILE.version 1, 2, 3 by read-modify-write, never pinned at 1 (F-1)', async () => {
      await store.write(TREE);
      const versions: unknown[] = [];
      for (const [seq, rev] of [
        [1, REV_A],
        [2, REV_A2],
        [3, REV_A],
      ] as const) {
        // oxlint-disable-next-line no-await-in-loop -- each write must land before the next
        expect((await store.write(writeA(seq, rev))).applied).toBe(true);
        // oxlint-disable-next-line no-await-in-loop
        versions.push((await fileOf('a.py'))?.properties['version']);
      }
      expect(versions).toEqual([1, 2, 3]);
    });

    it('a MERGE never blanks an identity node: null and undefined are pruned (INV-11)', async () => {
      await seed();
      await store.write(
        replace(
          'pkg/b.py',
          2,
          REV_B2,
          [
            moduleRow(B_MOD, 'pkg/b.py', REV_B2, 'b'),
            callRow(B_CALL, 'pkg/b.py', REV_B2, 'f'),
            {
              label: 'SYMBOL',
              key: S_F,
              properties: { fqn: S_F, kind: null, language: undefined, package: 'p1' },
            },
            {
              label: 'SYMBOL',
              key: S_H,
              properties: { fqn: S_H, kind: null, language: undefined },
            },
            codeHalf('pkg/b.py', { interface_hash: null, loc: 4 }),
          ],
          [
            e('DEFINES', MOD(B_MOD), SYM(S_H)),
            e('IN_SCOPE', CALL(B_CALL), MOD(B_MOD)),
            e('CALLS', CALL(B_CALL), SYM(S_F), { status: 'resolved', reason: null }),
            e('SOURCE_FILE', MOD(B_MOD), FILE('pkg/b.py')),
          ],
        ),
      );
      expect(await h.readNode('SYMBOL', S_F)).toStrictEqual({
        fqn: S_F,
        language: 'python',
        kind: 'function',
        package: 'p1',
      });
      expect(await h.readNode('SYMBOL', S_H)).toStrictEqual({ fqn: S_H });
      expect((await fileOf('pkg/b.py'))?.properties).toMatchObject({
        interface_hash: 'i2',
        loc: 4,
      });
      const calls = (await store.readFile(wp('pkg/b.py'))).edges.find((x) => x.type === 'CALLS');
      expect(calls?.properties).toStrictEqual({ status: 'resolved' });
    });

    it('adversarial values round-trip intact and never reach Cypher text (INV-9, L-09)', async () => {
      await seed();
      const bBefore = await store.readFile(wp('pkg/b.py'));
      const evilFqn = `\`a.py\`/${ADVERSARIAL_VALUES[0]}().`;
      const methods = ADVERSARIAL_VALUES.map((value, i) =>
        methodRow(`file:a.py:METHOD:evil${i}`, 'a.py', REV_A2, value, {
          signature: value,
          docstring_head: value,
        }),
      );
      const receipt = await store.write(
        replace(
          'a.py',
          2,
          REV_A2,
          [moduleRow(A_MOD, 'a.py', REV_A2, 'a'), ...methods, sym(evilFqn, 'function')],
          [
            ...methods.map((m) => e('DECLARES', MOD(A_MOD), METHOD(m.key))),
            e('DEFINES', METHOD('file:a.py:METHOD:evil0'), SYM(evilFqn)),
          ],
        ),
      );
      expect(receipt).toMatchObject({ applied: true, statementCount: 1 });
      const read = await store.readFile(wp('a.py'));
      expect(byKey(read.nodes.filter((n) => n.label === 'METHOD'))).toEqual(byKey(methods));
      expect(await store.nodeKeys('SYMBOL')).toContain(evilFqn);
      expect(await h.readNode('SYMBOL', evilFqn)).toStrictEqual({
        fqn: evilFqn,
        language: 'python',
        kind: 'function',
      });
      // Nothing an injected clause could have touched moved.
      expect(await store.readFile(wp('pkg/b.py'))).toEqual(bBefore);
      expect(sorted(await store.nodeKeys('DIRECTORY'))).toEqual(['.', 'pkg']);
    });

    it("delete-file removes the file-owned subgraph and keeps other files' edges into its SYMBOLs (INV-5, INV-12)", async () => {
      await seed();
      const fileBefore = await fileOf('a.py');
      expect(await store.write(del('a.py', 9))).toMatchObject({
        applied: true,
        statementCount: 1,
        nodesDeleted: 3,
        removedSymbolIds: [S_A],
      });
      expect(await store.readFile(wp('a.py'))).toEqual({ nodes: [fileBefore], edges: [] });
      // S_F has no definer now, but b.py still calls it: it stays (BMO-50 line 3).
      expect(sorted(await store.nodeKeys('SYMBOL'))).toEqual(sorted([S_F, S_B]));
      expect(edgeLines((await store.readFile(wp('pkg/b.py'))).edges)).toContain(
        `CALLS ${B_CALL} -> ${S_F}`,
      );
      expect(await stateOf('a.py')).toEqual({
        file: 'a.py',
        seq: 9,
        revision_id: REV_A,
        nodeCount: 0,
      });
    });

    it('the orphan sweep removes exactly the SYMBOLs a write leaves unreached (INV-25)', async () => {
      await seed();
      // a.py drops f and its DEFINES: S_A loses its only incoming edge; S_F keeps b.py's CALLS.
      expect(
        await store.write(
          replace(
            'a.py',
            2,
            REV_A2,
            [moduleRow(A_MOD, 'a.py', REV_A2, 'a'), methodRow(A_G, 'a.py', REV_A2, 'g')],
            [e('DECLARES', MOD(A_MOD), METHOD(A_G))],
          ),
        ),
      ).toMatchObject({
        applied: true,
        statementCount: 1,
        nodesDeleted: 3,
        removedSymbolIds: [S_A],
      });
      expect(sorted(await store.nodeKeys('SYMBOL'))).toEqual(sorted([S_F, S_B]));
      // The sweep follows ALIAS_OF: a SYMBOL only an orphan reached goes in the same write.
      await store.write(
        replace(
          'a.py',
          3,
          REV_A,
          [...aRows(REV_A), sym(S_Z, 'variable')],
          [...A_EDGES, e('ALIAS_OF', SYM(S_A), SYM(S_Z))],
        ),
      );
      expect(await store.nodeKeys('SYMBOL')).toContain(S_Z);
      // a.py's MODULE and METHOD, S_A (its DEFINES gone), then S_Z (S_A's ALIAS_OF gone); sorted
      // by code unit ('0' < 'a'). S_F stays: b.py's CALLS still reaches it.
      expect(await store.write(del('a.py', 4))).toMatchObject({
        applied: true,
        nodesDeleted: 4,
        removedSymbolIds: [S_Z, S_A],
      });
      expect(sorted(await store.nodeKeys('SYMBOL'))).toEqual(sorted([S_F, S_B]));
    });

    it("a replace-file's own SYMBOL rows that nothing reaches go in the same write; a TAG stays (INV-25)", async () => {
      await store.write(TREE);
      // S_UP, S_Y and S_Z are rows of the op, so candidates; S_Y's one edge runs out of it, to S_F,
      // and S_Z's to a TAG, which no sweep removes.
      const receipt = await store.write(
        replace(
          'a.py',
          1,
          REV_A,
          [...aRows(REV_A), ...symbols([S_Y, S_Z, S_UP]), TAG_ROW],
          [...A_EDGES, alias(S_Y, S_F), e('TAGGED_BY', SYM(S_Z), TAG('source'))],
        ),
      );
      expect(receipt).toMatchObject({
        applied: true,
        statementCount: 1,
        nodesDeleted: 3,
        removedSymbolIds: [S_UP, S_Y, S_Z],
      });
      expect(sorted(await store.nodeKeys('SYMBOL'))).toEqual(sorted([S_A, S_F]));
      expect(await store.nodeKeys('TAG')).toEqual(['source']);
      expect(store.auditLog().map((a) => a.nodesDeleted)).toEqual([3]);
    });

    it('a replace-file sweeps what its removed edges reached and its own rows, both at once (INV-25)', async () => {
      await store.write(TREE);
      await store.write(writeA(1));
      // The new a.py drops f: S_F is a candidate only as the end of a removed edge, S_Y only as a
      // row nothing reaches. S_A is defined again.
      const receipt = await store.write(
        replace(
          'a.py',
          2,
          REV_A2,
          [
            moduleRow(A_MOD, 'a.py', REV_A2, 'a'),
            sym(S_A, 'module'),
            ...symbols([S_Y]),
            A_FILE_ROW,
          ],
          [e('DEFINES', MOD(A_MOD), SYM(S_A)), e('SOURCE_FILE', MOD(A_MOD), FILE('a.py'))],
        ),
      );
      // The old MODULE and METHOD, then S_Y and S_F.
      expect(receipt).toMatchObject({
        applied: true,
        nodesDeleted: 4,
        removedSymbolIds: [S_Y, S_F],
      });
      expect(await store.nodeKeys('SYMBOL')).toEqual([S_A]);
    });

    it('the sweep repeats to a fixpoint: a chain and a diamond go whole, what a survivor reaches stays until it goes (INV-25)', async () => {
      await seed();
      const links = [
        alias(S_A, C1),
        alias(C1, C2),
        alias(C2, C3),
        alias(S_A, D1),
        alias(S_A, D2),
        alias(D1, J),
        alias(D2, J),
        alias(S_F, E1),
        alias(S_A, K1),
        alias(K1, K2),
        alias(S_F, K2),
        alias(K2, K3),
      ];
      const reached = [C1, C2, C3, D1, D2, J, E1, K1, K2, K3];
      const kept = await store.write(
        replace('a.py', 2, REV_A2, [...aRows(REV_A2), ...symbols(reached)], [...A_EDGES, ...links]),
      );
      // Every SYMBOL keeps an incoming edge: only a.py's MODULE and METHOD go.
      expect(kept).toMatchObject({ applied: true, nodesDeleted: 2 });
      expect(kept.removedSymbolIds).toBeUndefined();
      // a.py's two code nodes; S_A, then C1, C2, C3, D1, D2, K1 and, once both are gone, J. b.py still
      // calls S_F, so S_F stays, with E1, with K2 (S_F's edge holds it) and with K3 below K2.
      expect(await store.write(del('a.py', 3))).toMatchObject({
        applied: true,
        nodesDeleted: 10,
        removedSymbolIds: [C1, C2, C3, D1, D2, J, K1, S_A],
      });
      expect(sorted(await store.nodeKeys('SYMBOL'))).toEqual(sorted([S_F, S_B, E1, K2, K3]));
      // b.py's CALLS was S_F's last edge in: b.py's two code nodes, S_B, S_F, then what S_F reached.
      expect(await store.write(del('pkg/b.py', 2))).toMatchObject({
        applied: true,
        nodesDeleted: 7,
        removedSymbolIds: [E1, K2, K3, S_F, S_B],
      });
      expect(await store.nodeKeys('SYMBOL')).toEqual([]);
    });

    it('the sweep stops at a cycle and a self-loop: a SYMBOL an edge still targets stays (INV-25)', async () => {
      await store.write(TREE);
      const links = [
        alias(S_A, P),
        alias(P, Q),
        alias(Q, P),
        alias(S_A, L),
        alias(L, L),
        alias(Q, R1),
        alias(L, R2),
      ];
      await store.write(
        replace(
          'a.py',
          1,
          REV_A,
          [...aRows(REV_A), ...symbols([P, Q, L, R1, R2])],
          [...A_EDGES, ...links],
        ),
      );
      // S_A and S_F lose their DEFINES; P keeps Q's edge, Q keeps P's, L its own, R1 Q's, R2 L's.
      expect(await store.write(del('a.py', 2))).toMatchObject({
        applied: true,
        nodesDeleted: 4,
        removedSymbolIds: [S_A, S_F],
      });
      expect(sorted(await store.nodeKeys('SYMBOL'))).toEqual(sorted([L, P, Q, R1, R2]));
    });

    it('a write not applied, or rejected, sweeps nothing, even one that would orphan SYMBOLs (INV-25)', async () => {
      await store.write(TREE);
      await store.write(writeA(1));
      // Each write below, were it written, would leave S_F with no edge in.
      const withoutF = (rev: string): NodeRow[] => [
        moduleRow(A_MOD, 'a.py', rev, 'a'),
        sym(S_A, 'module'),
        A_FILE_ROW,
      ];
      const withoutFEdges = [
        e('DEFINES', MOD(A_MOD), SYM(S_A)),
        e('SOURCE_FILE', MOD(A_MOD), FILE('a.py')),
      ];
      expectNotApplied(await store.write(del('a.py', 1)), { reason: 'stale-seq', current: 1 });
      // The same revision and the same (empty) resolve output: F-1's no-op, whatever the rows say.
      expectNotApplied(
        await store.write(replace('a.py', 2, REV_A, withoutF(REV_A), withoutFEdges)),
        {
          reason: 'revision-unchanged',
          revision_id: REV_A,
        },
      );
      const dangling = replace('a.py', 3, REV_A2, withoutF(REV_A2), [
        ...withoutFEdges,
        e('DEFINES', MOD(A_MOD), SYM('`nowhere.py`/ghost().')),
      ]);
      expect(await rejection(store.write(dangling))).toBe('WRITE_SHAPE_VIOLATION');
      expect(sorted(await store.nodeKeys('SYMBOL'))).toEqual(sorted([S_A, S_F]));
      expect(store.auditLog()).toHaveLength(1);
    });

    it('delete-file of a FILE the code tier never wrote applies and leaves the walker its FILE (INV-8, INV-25)', async () => {
      await store.write(TREE);
      const receipt = await store.write(del('pkg/b.py', 1));
      expect(receipt).toMatchObject({ applied: true, statementCount: 1, nodesDeleted: 0 });
      expect(receipt.removedSymbolIds).toBeUndefined();
      // No status, no version: those bracket a replace-file, and none ran.
      expect(await store.readFile(wp('pkg/b.py'))).toEqual({
        nodes: [fsFile('pkg/b.py', REV_B)],
        edges: [],
      });
      expect(await stateOf('pkg/b.py')).toEqual({
        file: 'pkg/b.py',
        seq: 1,
        revision_id: REV_B,
        nodeCount: 0,
      });
      expect(store.auditLog().map((a) => [a.scope, a.nodesDeleted])).toEqual([
        [{ kind: 'file', file: 'pkg/b.py' }, 0],
      ]);
    });

    it('refuses a whole-graph drop without allowDropGraph and changes nothing (INV-7)', async () => {
      await seed();
      const before = [await store.fileStates(), await store.stats(), store.auditLog()];
      expect(await rejection(store.write(mergeFs({ removals: [wp('.')] })))).toBe(
        'UNSAFE_DELETE_REFUSED',
      );
      expect([await store.fileStates(), await store.stats(), store.auditLog()]).toEqual(before);
      expect(sorted(await store.nodeKeys('DIRECTORY'))).toEqual(['.', 'pkg']);
    });

    it('appends one audit entry per destructive write, and none for a write not applied (INV-8)', async () => {
      await store.write(TREE);
      expect(store.auditLog()).toEqual([]);
      await store.write(writeA(1));
      await store.write(writeA(1, REV_A2));
      // a.py's MODULE and METHOD, and S_A and S_F, which nothing else reaches.
      await store.write(del('a.py', 2));
      const audit = store.auditLog();
      expect(audit.map((a) => [a.scope, a.nodesDeleted])).toEqual([
        [{ kind: 'file', file: 'a.py' }, 0],
        [{ kind: 'file', file: 'a.py' }, 4],
      ]);
      for (const entry of audit) {
        expect(typeof entry.at).toBe('number');
        expect(entry.calledBy).not.toBe('');
      }
    });

    // ── merge-filesystem removals (sprint 72, controller decision 178) ──
    // Expected values from MemoryStore's merge-filesystem (packages/sink/src/memory-graph-store.ts):
    // each removal path in order, on what the earlier ones left, takes the DIRECTORY at the path,
    // the FILE at it and every entry under `<path>/`, or else only the FILE at it; one audit entry
    // per path; the removals come before the op's adds; a dangling link rejects the whole op.

    /** The audit entries appended since `before` entries, as [scope, nodesDeleted, calledBy]. */
    const auditSince = (before: number): unknown[] =>
      store
        .auditLog()
        .slice(before)
        .map((a) => [a.scope, a.nodesDeleted, a.calledBy]);
    const counts = async (): Promise<[number, number]> => {
      const { nodeCount, edgeCount } = await store.stats();
      return [nodeCount, edgeCount];
    };
    /** What a rejected merge-filesystem must leave as it was (INV-20). */
    const snapshot = async (): Promise<unknown[]> => [
      await store.fileStates(),
      await counts(),
      store.auditLog(),
      sorted(await store.nodeKeys('FILE')),
      sorted(await store.nodeKeys('DIRECTORY')),
      await h.readNode('FILE', 'a.py'),
    ];

    it('a FILE removal takes the FILE entry and its edges, and leaves the code tier (decision 178, INV-5, INV-8)', async () => {
      await seed();
      const [nodes, edges] = await counts();
      const audited = store.auditLog().length;
      const receipt = await store.write(mergeFs({ removals: [wp('a.py')] }));
      expect(receipt).toMatchObject({ applied: true, statementCount: 1, nodesDeleted: 1 });
      expect(receipt.removedSymbolIds).toBeUndefined();
      // The FILE, its HAS_ENTRY from '.' and the SOURCE_FILE from a.py's MODULE.
      expect(await counts()).toEqual([nodes - 1, edges - 2]);
      expect(sorted(await store.nodeKeys('FILE'))).toEqual(['pkg/b.py']);
      expect(sorted(await store.nodeKeys('DIRECTORY'))).toEqual(['.', 'pkg']);
      // The code tier is delete-file's: a.py's MODULE and METHOD keep their edges; no sweep runs.
      const { nodes: owned, edges: leaving } = await store.readFile(wp('a.py'));
      expect(byKey(owned)).toEqual([
        methodRow(A_F, 'a.py', REV_A, 'f'),
        moduleRow(A_MOD, 'a.py', REV_A, 'a'),
      ]);
      expect(edgeLines(leaving)).toEqual([
        `DECLARES ${A_MOD} -> ${A_F}`,
        `DEFINES ${A_F} -> ${S_F}`,
        `DEFINES ${A_MOD} -> ${S_A}`,
      ]);
      expect(sorted(await store.nodeKeys('SYMBOL'))).toEqual(sorted([S_A, S_F, S_B]));
      expect(auditSince(audited)).toEqual([fileAudit('a.py', 1)]);
    });

    it('a DIRECTORY removal takes its subtree by path at a segment boundary: never pkg.py, pkgx or Pkg (decision 178)', async () => {
      await seed();
      await store.write(
        mergeFs({
          directories: [dirRow('pkg/sub'), dirRow('pkgx'), dirRow('Pkg')],
          files: [
            fsFile('pkg/sub/d.py', REV_B),
            fsFile('pkgx/c.py', REV_B),
            fsFile('pkg.py', REV_B),
            fsFile('Pkg/e.py', REV_B),
            // Round two (review): under pkg by path, but no HAS_ENTRY reaches it.
            fsFile('pkg/unlinked.py', REV_B),
          ],
          links: [
            link('pkg', 'DIRECTORY', 'pkg/sub'),
            link('pkg/sub', 'FILE', 'pkg/sub/d.py'),
            link('.', 'DIRECTORY', 'pkgx'),
            link('pkgx', 'FILE', 'pkgx/c.py'),
            link('.', 'FILE', 'pkg.py'),
            link('.', 'DIRECTORY', 'Pkg'),
            link('Pkg', 'FILE', 'Pkg/e.py'),
          ],
        }),
      );
      const [nodes, edges] = await counts();
      const audited = store.auditLog().length;
      const receipt = await store.write(mergeFs({ removals: [wp('pkg')] }));
      expect(receipt).toMatchObject({ applied: true, statementCount: 1, nodesDeleted: 5 });
      // pkg, pkg/sub, pkg/b.py, pkg/sub/d.py and pkg/unlinked.py; four HAS_ENTRY edges and b.py's
      // SOURCE_FILE.
      expect(await counts()).toEqual([nodes - 5, edges - 5]);
      expect(sorted(await store.nodeKeys('DIRECTORY'))).toEqual(sorted(['.', 'Pkg', 'pkgx']));
      expect(sorted(await store.nodeKeys('FILE'))).toEqual(
        sorted(['Pkg/e.py', 'a.py', 'pkg.py', 'pkgx/c.py']),
      );
      expect(sorted(await store.nodeKeys('MODULE'))).toEqual(sorted([A_MOD, B_MOD]));
      expect(auditSince(audited)).toEqual([subtreeAudit('pkg', 5)]);
    });

    it('removals apply in order on what the earlier ones left: one audit entry each, a repeat and a missing path at 0 (decision 178, INV-8)', async () => {
      await store.write(TREE);
      // A FILE and a DIRECTORY at one path: the DIRECTORY makes it a subtree removal of both.
      // Round two (review): a DIRECTORY under it removed after it, an empty DIRECTORY, and a FILE
      // under a path that has no DIRECTORY (ghost), which a path with no DIRECTORY never takes.
      await store.write(
        mergeFs({
          directories: [dirRow('both'), dirRow('both/sub'), dirRow('empty')],
          files: [
            fsFile('both', REV_B),
            fsFile('both/x.py', REV_B),
            fsFile('ghost/child.py', REV_B),
          ],
          links: [
            link('.', 'DIRECTORY', 'both'),
            link('.', 'FILE', 'both'),
            link('both', 'FILE', 'both/x.py'),
            link('both', 'DIRECTORY', 'both/sub'),
            link('.', 'DIRECTORY', 'empty'),
          ],
        }),
      );
      const audited = store.auditLog().length;
      const removals = 'pkg/b.py pkg pkg missing.py both both/x.py both/sub empty ghost'
        .split(' ')
        .map(wp);
      const receipt = await store.write(mergeFs({ removals }));
      expect(receipt).toMatchObject({ applied: true, statementCount: 1, nodesDeleted: 7 });
      expect(auditSince(audited)).toEqual([
        fileAudit('pkg/b.py', 1),
        // pkg/b.py went with the path before: the DIRECTORY alone is left to take.
        subtreeAudit('pkg', 1),
        // Nothing left at pkg, so no DIRECTORY: a file-scope entry that took nothing.
        fileAudit('pkg', 0),
        fileAudit('missing.py', 0),
        subtreeAudit('both', 4),
        fileAudit('both/x.py', 0),
        // both took the DIRECTORY at both/sub: no DIRECTORY left there, so a file-scope entry.
        fileAudit('both/sub', 0),
        subtreeAudit('empty', 1),
        fileAudit('ghost', 0),
      ]);
      expect(sorted(await store.nodeKeys('DIRECTORY'))).toEqual(['.']);
      expect(sorted(await store.nodeKeys('FILE'))).toEqual(['a.py', 'ghost/child.py']);
    });

    it('removal paths that take nothing still run the adds beside them (decision 178, review)', async () => {
      await store.write(TREE);
      const [nodes, edges] = await counts();
      const audited = store.auditLog().length;
      const receipt = await store.write(
        mergeFs({
          removals: [wp('missing.py'), wp('gone')],
          files: [fsFile('new.py', REV_A)],
          links: [link('.', 'FILE', 'new.py')],
        }),
      );
      expect(receipt).toMatchObject({ applied: true, statementCount: 1, nodesDeleted: 0 });
      expect(await counts()).toEqual([nodes + 1, edges + 1]);
      expect(sorted(await store.nodeKeys('FILE'))).toEqual(['a.py', 'new.py', 'pkg/b.py']);
      expect(auditSince(audited)).toEqual([fileAudit('missing.py', 0), fileAudit('gone', 0)]);
    });

    it('an entry removed and added again in one op starts fresh, with only the links the op gives it (decision 178)', async () => {
      await seed();
      const [nodes, edges] = await counts();
      const audited = store.auditLog().length;
      const receipt = await store.write(
        mergeFs({
          removals: [wp('a.py'), wp('pkg')],
          directories: [dirRow('pkg')],
          files: [fsFile('a.py', REV_A2)],
          links: [link('.', 'FILE', 'a.py'), link('.', 'DIRECTORY', 'pkg')],
        }),
      );
      expect(receipt).toMatchObject({ applied: true, statementCount: 1, nodesDeleted: 3 });
      // Gone: a.py, pkg, pkg/b.py and five edges (three HAS_ENTRY, two SOURCE_FILE); back: a.py,
      // pkg and their two HAS_ENTRY links. No SOURCE_FILE comes back with the new a.py.
      expect(await counts()).toEqual([nodes - 1, edges - 3]);
      expect(await h.readNode('FILE', 'a.py')).toEqual({
        ...A_FILE_FS,
        content_hash: REV_A2,
        revision_id: REV_A2,
      });
      expect(await h.readNode('DIRECTORY', 'pkg')).toEqual(dirRow('pkg').properties);
      expect(sorted(await store.nodeKeys('FILE'))).toEqual(['a.py']);
      expect(edgeLines((await store.readFile(wp('a.py'))).edges)).not.toContain(
        `SOURCE_FILE ${A_MOD} -> a.py`,
      );
      expect(auditSince(audited)).toEqual([fileAudit('a.py', 1), subtreeAudit('pkg', 2)]);
    });

    it('a link to a removed entry the op does not add again is dangling: WRITE_SHAPE_VIOLATION, nothing changes (decision 178, INV-20)', async () => {
      await seed();
      const before = await snapshot();
      const danglingTarget = mergeFs({
        removals: [wp('pkg')],
        files: [fsFile('a.py', REV_A2)],
        links: [link('.', 'FILE', 'pkg/b.py')],
      });
      const danglingSource = mergeFs({
        removals: [wp('pkg')],
        directories: [dirRow('lib')],
        links: [link('pkg', 'DIRECTORY', 'lib')],
      });
      for (const op of [danglingTarget, danglingSource]) {
        expect(await rejection(store.write(op))).toBe('WRITE_SHAPE_VIOLATION');
        expect(await snapshot()).toEqual(before);
      }
    });

    it("the root '.' among other removal paths refuses the whole op: nothing removed, nothing audited (INV-7)", async () => {
      await seed();
      const before = [await store.fileStates(), await counts(), store.auditLog()];
      const op = mergeFs({ removals: [wp('pkg'), wp('.')] });
      expect(await rejection(store.write(op))).toBe('UNSAFE_DELETE_REFUSED');
      expect([await store.fileStates(), await counts(), store.auditLog()]).toEqual(before);
      expect(sorted(await store.nodeKeys('DIRECTORY'))).toEqual(['.', 'pkg']);
    });
  });
}
