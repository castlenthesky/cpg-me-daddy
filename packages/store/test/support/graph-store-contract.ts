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
// applied, notApplied, nodesDeleted and removedSymbolIds are pinned. BMO-158 (decision 196.2): where
// the two readings agree (a delete-file writes nothing; a replace-file whose rows and edges are all
// new and carry no FILE row writes them all), the sweep cases pin the write counts too, so the
// sweep's transient scaffold never shows in a receipt or an audit entry.
//
// Rows carry every property the schema requires (cardinality 'one'), so a FalkorStore harness can
// end each test with schema conformance.

import type {
  EdgeType,
  GraphEdge,
  GraphNode,
  GraphPayload,
  NodeLabel,
  WorkspacePath,
} from '@cpg/model';
import { isWorkspacePath, makeNodeId } from '@cpg/model';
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
  /**
   * The store's whole-graph read (controller decision 198a): MemoryStore.readAll, FalkorStore.readAll.
   * C-STORE's GraphStore does not declare it (NullGraphStore and host sinks have none), so the
   * harness hands it over.
   */
  readAll(): Promise<GraphPayload>;
  /**
   * BMO-186 (C-STORE INV-30): removes the FILE at `path`'s `extract_build` and changes no other
   * property, node, edge or code tier record, as a graph written before INV-30 holds that FILE:
   * FalkorDB keeps a graph across builds. The suite calls it on a FILE that has one.
   */
  forgetBuild(path: string): Promise<void>;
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
// BMO-186 (C-STORE INV-30): every replace-file names the extraction build that produced it. The
// suite writes BUILD_1 unless a case says otherwise.
const BUILD_1 = 'e1'.repeat(32);
const BUILD_2 = 'e2'.repeat(32);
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
  build: string = BUILD_1,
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

// Schema version 15 (ND-17): a MANIFEST per manifest file anchors DECLARES_PACKAGE and REQUIRES to
// PACKAGE identity nodes; a write sweeps a PACKAGE it leaves with no incoming edge (sparse).
const ROOT_PJ = 'package.json';
const PKG_PJ = 'pkg/package.json';
const REV_M = 'c1'.repeat(32);
const REV_M2 = 'c2'.repeat(32);
const P_ROOT = 'pkg:npm/root';
const P_LIB = 'pkg:npm/lib';
const P_YAML = 'pkg:npm/yaml';
const P_ZOD = 'pkg:npm/zod';
const manifestId = (file: string): string => `file:${file}:MANIFEST:$root`;
const MANIFEST = (file: string): End => ['MANIFEST', manifestId(file)];
const PKG = (purl: string): End => ['PACKAGE', purl];
const manifestRow = (file: string, rev: string, root: string, name: string): NodeRow => ({
  label: 'MANIFEST',
  key: manifestId(file),
  properties: { file, revision_id: rev, ecosystem: 'npm', root, status: 'ready', name },
});
const packageRow = (purl: string): NodeRow => ({
  label: 'PACKAGE',
  key: purl,
  properties: { purl, ecosystem: 'npm', name: purl.slice('pkg:npm/'.length) },
});
const requires = (file: string, purl: string, group = 'dependencies'): EdgeRow =>
  e('REQUIRES', MANIFEST(file), PKG(purl), { group, spec: '^1.0.0', link: 'remote' });
/** A manifest replace-file: its MANIFEST, the PACKAGE it declares and those it requires. */
const writeManifest = (
  file: string,
  seq: number,
  rev: string,
  declares: string,
  required: readonly string[],
  extraEdges: readonly EdgeRow[] = [],
): ReplaceOp =>
  replace(
    file,
    seq,
    rev,
    [
      manifestRow(
        file,
        rev,
        file.includes('/') ? file.slice(0, file.lastIndexOf('/')) : '.',
        declares,
      ),
      ...[declares, ...required].map(packageRow),
    ],
    [
      e('SOURCE_FILE', MANIFEST(file), FILE(file)),
      e('DECLARES_PACKAGE', MANIFEST(file), PKG(declares)),
      ...required.map((purl) => requires(file, purl)),
      ...extraEdges,
    ],
  );
const MANIFEST_TREE: WriteOp = {
  kind: 'merge-filesystem',
  directories: [dirRow('.'), dirRow('pkg')],
  files: [fsFile(ROOT_PJ, REV_M), fsFile(PKG_PJ, REV_M)],
  links: [link('.', 'DIRECTORY', 'pkg'), link('.', 'FILE', ROOT_PJ), link('pkg', 'FILE', PKG_PJ)],
  moves: [],
  removals: [],
};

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

// Controller decisions 258, 259 (C-STORE INV-26): the error replace-file, its FILE row alone.
const errorRow = (path: string, reason?: string): NodeRow =>
  codeHalf(path, { status: 'error', ...(reason !== undefined && { error_reason: reason }) });
const errorA = (seq: number, reason?: string): WriteOp =>
  replace('a.py', seq, REV_A, [errorRow('a.py', reason)]);
// L5f (decision 328b): a.py's ready write, its FILE row with `extra` beside interface_hash and loc.
const writeAWith = (seq: number, rev: string, extra: Properties): WriteOp =>
  replace(
    'a.py',
    seq,
    rev,
    [...aCode(rev), codeHalf('a.py', { interface_hash: 'i1', loc: 3, ...extra })],
    A_EDGES,
  );
// Controller decision 264 (C-STORE INV-27): mark-stale, one `[file, stale_reason]` per entry.
const mark = (seq: number, ...files: readonly (readonly [string, string])[]): WriteOp => ({
  kind: 'mark-stale',
  seq,
  files: files.map(([file, reason]) => ({ file: wp(file), stale_reason: reason })),
});
/** `p` with the FILE at `path`'s data merged with `data` (every other node and edge as it is). */
const withFile = (p: GraphPayload, path: string, data: Record<string, unknown>): GraphPayload => ({
  ...p,
  nodes: p.nodes.map((n) =>
    n.id === makeNodeId({ form: 'file', path: wp(path) })
      ? { ...n, data: { ...n.data, ...data } }
      : n,
  ),
});
/** a.py's FILE as TREE writes it: the filesystem half. */
const A_FS = {
  path: 'a.py',
  name: 'a.py',
  language: 'python',
  content_hash: REV_A,
  revision_id: REV_A,
};

// Controller decision 200 (sprint 83): b.py with a whole resolve output (decisions 138, 148, 155):
// the CALLS and IMPORTS edges into a.py's f, and the IMPORT's resolution carrier (one entry per
// bound name, '' for a name whose answer wrote an edge).
const B_IMPORT = 'file:pkg/b.py:IMPORT:$root:0';
const IMP = (key: string): End => ['IMPORT', key];
const CARRIER: Properties = {
  resolution_status: ['', 'unresolved'],
  resolution_reason: ['', 'name-not-exported'],
  target_module: ['', 'a.py'],
};
const importRow = (carrier: Properties): NodeRow => ({
  label: 'IMPORT',
  key: B_IMPORT,
  properties: {
    source_text: 'from a import f, g',
    imported_names: ['f', 'g'],
    is_type_only: false,
    ...common('pkg/b.py', REV_B),
    ...carrier,
  },
});
const CALLS_F = e('CALLS', CALL(B_CALL), SYM(S_F), { status: 'resolved' });
const IMPORTS_F = e('IMPORTS', IMP(B_IMPORT), SYM(S_F), { status: 'resolved' });
/** b.py's call reaching `fqn`, one of several (BMO-266), and how a test prints that edge. */
const callsTo = (fqn: string, status = 'ambiguous'): EdgeRow =>
  e('CALLS', CALL(B_CALL), SYM(fqn), { status, confidence: 0.5 });
const callsLine = (fqn: string, status = 'ambiguous'): string => `${fqn} ${status} 0.5`;
// Two more sources of resolve edges in b.py: a class (INHERITS_FROM) and a second call of f.
const B_TYPE = 'file:pkg/b.py:TYPE_DECL:B';
const B_CALL2 = 'file:pkg/b.py:CALL:$root:1';
const TD = (key: string): End => ['TYPE_DECL', key];
const typeDeclRow: NodeRow = {
  label: 'TYPE_DECL',
  key: B_TYPE,
  properties: {
    name: 'B',
    kind: 'class',
    exported: true,
    structural: false,
    // Sprint 89c (decision 272, C-EXTRACT I27): every TYPE_DECL carries base_names and bases_complete
    // (required: cardinality one). B's two bases: A (INHERITS_FROM S_A) and Ghost (unresolved).
    base_names: ['A', 'Ghost'],
    bases_complete: true,
    ...common('pkg/b.py', REV_B),
  },
};
/** typeDeclRow with `props` merged in (sprint 89c: the base carrier on a TYPE_DECL). */
const typeDeclWith = (props: Properties): NodeRow => ({
  ...typeDeclRow,
  properties: { ...typeDeclRow.properties, ...props },
});
/** The edge types decision 138 compares (LOADS since BMO-204). */
const RESOLVE_TYPES: ReadonlySet<string> = new Set(['CALLS', 'IMPORTS', 'LOADS', 'INHERITS_FROM']);
/**
 * b.py at REV_B: `resolve` as its resolve edges, `carrier` on its IMPORT, `call` merged into its
 * CALL row's properties, and `extra` rows.
 */
const resolvedB = (
  seq: number,
  carrier: Properties = CARRIER,
  resolve: readonly EdgeRow[] = [CALLS_F, IMPORTS_F],
  extra: readonly NodeRow[] = [],
  call: Properties = {},
): ReplaceOp =>
  replace(
    'pkg/b.py',
    seq,
    REV_B,
    [
      ...B_ROWS.map((row) =>
        row.key === B_CALL ? { ...row, properties: { ...row.properties, ...call } } : row,
      ),
      importRow(carrier),
      ...extra,
    ],
    [...B_EDGES.filter((edge) => edge.type !== 'CALLS'), ...resolve],
  );
/** b.py at `seq` with `imp` on its IMPORT and, when given, `bases` on a TYPE_DECL B (sprint 89c). */
const bWith = (seq: number, imp: Properties, bases?: Properties): ReplaceOp =>
  resolvedB(seq, imp, undefined, bases === undefined ? [] : [typeDeclWith(bases)]);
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
  symbolRow: sym,
  MOD,
  METHOD,
  FILE,
  SYM,
  S_A,
  S_F,
  del,
  dirRow,
  fsFile,
  link,
  mergeFs,
  writeB,
  REV_B,
  resolvedB,
  CALLS_F,
  IMPORTS_F,
  B_CALL,
  CARRIER,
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

// ── the whole-graph read (controller decision 198a) ──
// Written from the fixtures above and C-MODEL's id rule: what MemoryStore holds for these writes. A
// node is { id, type, name?, data }, name being data's name when that is a string; an edge
// { source, target, type, data? }, data only when not empty. Compared by the order rule (nodes by
// id then type, edges by source, type, target), since MemoryStore keeps its insertion order.
const dirId = (path: string): string => makeNodeId({ form: 'directory', path: wp(path) });
const fileId = (path: string): string => makeNodeId({ form: 'file', path: wp(path) });
const gnode = (id: string, type: string, data: Properties): GraphNode => ({
  id,
  type,
  ...(typeof data['name'] === 'string' ? { name: data['name'] } : {}),
  data,
});
const rowNode = (row: NodeRow): GraphNode => gnode(row.key, row.label, row.properties);
const gedge = (type: string, source: string, target: string, data?: Properties): GraphEdge => ({
  source,
  target,
  type,
  ...(data !== undefined ? { data } : {}),
});
const SEED_NODES: readonly GraphNode[] = [
  gnode(dirId('.'), 'DIRECTORY', dirRow('.').properties),
  gnode(dirId('pkg'), 'DIRECTORY', dirRow('pkg').properties),
  gnode(fileId('a.py'), 'FILE', {
    ...fsFile('a.py', REV_A).properties,
    interface_hash: 'i1',
    loc: 3,
    status: 'ready',
    version: 1,
    extract_build: BUILD_1,
  }),
  gnode(fileId('pkg/b.py'), 'FILE', {
    ...fsFile('pkg/b.py', REV_B).properties,
    interface_hash: 'i2',
    loc: 1,
    status: 'ready',
    version: 1,
    extract_build: BUILD_1,
  }),
  ...aCode(REV_A).map(rowNode),
  ...B_ROWS.filter((row) => row.label !== 'FILE').map(rowNode),
];
const SEED_EDGES: readonly GraphEdge[] = [
  gedge('HAS_ENTRY', dirId('.'), dirId('pkg')),
  gedge('HAS_ENTRY', dirId('.'), fileId('a.py')),
  gedge('HAS_ENTRY', dirId('pkg'), fileId('pkg/b.py')),
  gedge('DECLARES', A_MOD, A_F),
  gedge('DEFINES', A_MOD, S_A),
  gedge('DEFINES', A_F, S_F),
  gedge('SOURCE_FILE', A_MOD, fileId('a.py')),
  gedge('DEFINES', B_MOD, S_B),
  gedge('IN_SCOPE', B_CALL, B_MOD),
  gedge('CALLS', B_CALL, S_F, { status: 'resolved' }),
  gedge('SOURCE_FILE', B_MOD, fileId('pkg/b.py')),
];
/** The seed's payload less the nodes in `gone` and every edge touching one. */
const seedWithout = (gone: ReadonlySet<string>): GraphPayload => ({
  seq: -1,
  nodes: SEED_NODES.filter((n) => !gone.has(n.id)),
  edges: SEED_EDGES.filter((x) => !gone.has(x.source) && !gone.has(x.target)),
});
const byNode = (a: GraphNode, b: GraphNode): number => order(a.id, b.id) || order(a.type, b.type);
const byEdge = (a: GraphEdge, b: GraphEdge): number =>
  order(a.source, b.source) || order(a.type ?? '', b.type ?? '') || order(a.target, b.target);
const ordered = (p: GraphPayload): GraphPayload => ({
  seq: p.seq,
  nodes: p.nodes.toSorted(byNode),
  edges: p.edges.toSorted(byEdge),
});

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

// ── BMO-158 (controller decision 196b): random alias graphs against a naive model of INV-25 ──

type Pair = readonly [string, string];

/** Cases in the differential, and the seed of its draws: the same graphs on every run. */
const ALIAS_CASES = 40;
const ALIAS_SEED = 0x5eed80;

/** A fixed-seed LCG read through its high bits (an LCG's low bits cycle short). */
function lcg(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return (state >>> 16) / 65536;
  };
}

/**
 * One random case, on files and SYMBOLs of its own: b.py DEFINES `refd`; a.py writes every SYMBOL
 * of `all`, DEFINES `touched` and adds `aliases` (self-loops and cycles among them); then a.py is
 * deleted or rewritten (`trigger`), and last b.py is deleted.
 */
interface AliasCase {
  readonly index: number;
  readonly aFile: string;
  readonly bFile: string;
  readonly aMod: string;
  readonly bMod: string;
  readonly all: readonly string[];
  readonly aliases: readonly Pair[];
  readonly refd: readonly string[];
  readonly touched: readonly string[];
  readonly trigger:
    | { readonly kind: 'delete' }
    | {
        readonly kind: 'rewrite';
        readonly rows: readonly string[];
        readonly defines: readonly string[];
        readonly aliases: readonly Pair[];
      };
}

function aliasCases(count: number, seed: number): AliasCase[] {
  const r = lcg(seed);
  const below = (n: number): number => Math.floor(r() * n);
  const some = (keys: readonly string[], p: number): string[] => keys.filter(() => r() < p);
  const one = (keys: readonly string[]): string => {
    const key = keys[below(keys.length)];
    if (key === undefined) throw new Error('aliasCases: no key to draw');
    return key;
  };
  const pairs = (keys: readonly string[], n: number): Pair[] => {
    const drawn = new Map<string, Pair>();
    for (let k = 0; k < n && keys.length > 0; k += 1) {
      const pair: Pair = [one(keys), one(keys)];
      drawn.set(pair.join('\u0000'), pair);
    }
    return [...drawn.values()];
  };
  return Array.from({ length: count }, (_, index) => {
    const size = 1 + below(7);
    const all = Array.from({ length: size }, (_slot, k) => `\`0.py\`/x${index}_${k}.`);
    const aliases = pairs(all, below(2 * size + 1));
    const refd = some(all, 0.2);
    const touched = some(all, 0.5);
    const rows = r() < 0.5 ? undefined : some(all, 0.5);
    return {
      index,
      aFile: `x${index}a.py`,
      bFile: `x${index}b.py`,
      aMod: `file:x${index}a.py:MODULE:$root`,
      bMod: `file:x${index}b.py:MODULE:$root`,
      all,
      aliases,
      refd,
      touched,
      trigger:
        rows === undefined
          ? { kind: 'delete' }
          : {
              kind: 'rewrite',
              rows,
              defines: some(rows, 0.5),
              aliases: pairs(rows, below(rows.length + 1)),
            },
    };
  });
}

/** One write of a case and what it does to the model's graph. */
interface AliasStep {
  readonly name: string;
  readonly op: WriteOp;
  /** The file it writes: its MODULE DEFINES `defines` after it (none after a delete-file). */
  readonly file: string;
  readonly defines: readonly string[];
  /** Its SYMBOL rows: sweep candidates beside what the file's old nodes touched. */
  readonly rows: readonly string[];
  readonly aliases: readonly Pair[];
  /** The file's code nodes it removes: its old MODULE, if it had one. */
  readonly fileNodes: number;
}

const defining = (mod: string, keys: readonly string[]): EdgeRow[] =>
  keys.map((key) => e('DEFINES', MOD(mod), SYM(key)));
const aliasing = (list: readonly Pair[]): EdgeRow[] => list.map(([from, to]) => alias(from, to));

function aliasSteps(c: AliasCase): AliasStep[] {
  const none = { defines: [], rows: [], aliases: [] };
  const last: AliasStep =
    c.trigger.kind === 'delete'
      ? { name: 'a.py deleted', op: del(c.aFile, 2), file: c.aFile, ...none, fileNodes: 1 }
      : {
          name: 'a.py rewritten',
          op: replace(
            c.aFile,
            2,
            REV_A2,
            [moduleRow(c.aMod, c.aFile, REV_A2, 'a'), ...symbols(c.trigger.rows)],
            [...defining(c.aMod, c.trigger.defines), ...aliasing(c.trigger.aliases)],
          ),
          file: c.aFile,
          defines: c.trigger.defines,
          rows: c.trigger.rows,
          aliases: c.trigger.aliases,
          fileNodes: 1,
        };
  return [
    {
      name: 'b.py defines',
      op: replace(
        c.bFile,
        1,
        REV_B,
        [moduleRow(c.bMod, c.bFile, REV_B, 'b'), ...symbols(c.refd)],
        defining(c.bMod, c.refd),
      ),
      file: c.bFile,
      defines: c.refd,
      rows: c.refd,
      aliases: [],
      fileNodes: 0,
    },
    {
      name: 'a.py writes',
      op: replace(
        c.aFile,
        1,
        REV_A,
        [moduleRow(c.aMod, c.aFile, REV_A, 'a'), ...symbols(c.all)],
        [...defining(c.aMod, c.touched), ...aliasing(c.aliases)],
      ),
      file: c.aFile,
      defines: c.touched,
      rows: c.all,
      aliases: c.aliases,
      fileNodes: 0,
    },
    last,
    { name: 'b.py deleted', op: del(c.bFile, 2), file: c.bFile, ...none, fileNodes: 1 },
  ];
}

/** The model's graph: its SYMBOLs, its ALIAS_OF edges, and what each file's MODULE DEFINES. */
interface AliasModel {
  readonly symbols: Set<string>;
  readonly aliases: Map<string, Pair>;
  readonly defines: Map<string, readonly string[]>;
}

const newAliasModel = (): AliasModel => ({
  symbols: new Set(),
  aliases: new Map(),
  defines: new Map(),
});

/** Whether `from` reaches `to` over `pairs` in one edge or more. */
function reaches(pairs: readonly Pair[], from: string, to: string): boolean {
  const seen = new Set<string>();
  const stack = [from];
  for (let at = stack.pop(); at !== undefined; at = stack.pop()) {
    for (const [source, target] of pairs) {
      if (source !== at || seen.has(target)) continue;
      if (target === to) return true;
      seen.add(target);
      stack.push(target);
    }
  }
  return false;
}

/**
 * INV-25 as amended (decision 196), naively: D is what the candidate SYMBOLs reach; a SYMBOL of D is
 * live when a node that is no SYMBOL (`held`) or one outside D has an edge into it, or a live one
 * does, repeated until nothing changes; the rest of D goes, sorted by code unit.
 */
function naiveSweep(
  symbolSet: ReadonlySet<string>,
  pairs: readonly Pair[],
  held: ReadonlySet<string>,
  candidates: readonly string[],
): { readonly reach: ReadonlySet<string>; readonly removed: readonly string[] } {
  const reach = new Set(candidates.filter((key) => symbolSet.has(key)));
  for (let grew = true; grew;) {
    grew = false;
    for (const [from, to] of pairs) {
      if (reach.has(from) && !reach.has(to)) {
        reach.add(to);
        grew = true;
      }
    }
  }
  const live = new Set(
    [...reach].filter(
      (key) => held.has(key) || pairs.some(([from, to]) => to === key && !reach.has(from)),
    ),
  );
  for (let grew = true; grew;) {
    grew = false;
    for (const [from, to] of pairs) {
      if (live.has(from) && reach.has(to) && !live.has(to)) {
        live.add(to);
        grew = true;
      }
    }
  }
  return { reach, removed: [...reach].filter((key) => !live.has(key)).toSorted(order) };
}

interface AliasTally {
  deadCycle: number;
  liveCycle: number;
  deadSelfLoop: number;
  chained: number;
  keptAll: number;
}

/** Applies `step` to `model` and returns what the write must report. */
function modelWrite(
  model: AliasModel,
  step: AliasStep,
  tally: AliasTally,
): { readonly nodesDeleted: number; readonly removed: readonly string[] } {
  const touched = (model.defines.get(step.file) ?? []).filter((key) => model.symbols.has(key));
  for (const key of step.rows) model.symbols.add(key);
  for (const pair of step.aliases) model.aliases.set(pair.join('\u0000'), pair);
  if (step.op.kind === 'delete-file') model.defines.delete(step.file);
  else model.defines.set(step.file, step.defines);
  const pairs = [...model.aliases.values()];
  const held = new Set([...model.defines.values()].flat());
  const candidates = [...touched, ...step.rows];
  const { reach, removed } = naiveSweep(model.symbols, pairs, held, candidates);
  const gone = new Set(removed);
  const onCycle = (key: string): boolean =>
    pairs.some(([from, to]) => from === key && to !== key && reaches(pairs, to, key));
  for (const key of reach) {
    if (gone.has(key) && onCycle(key)) tally.deadCycle += 1;
    if (!gone.has(key) && onCycle(key)) tally.liveCycle += 1;
    if (gone.has(key) && model.aliases.has(`${key}\u0000${key}`)) tally.deadSelfLoop += 1;
    if (gone.has(key) && !candidates.includes(key)) tally.chained += 1;
  }
  if (reach.size > 0 && removed.length === 0) tally.keptAll += 1;
  for (const key of removed) model.symbols.delete(key);
  for (const [key, [from, to]] of model.aliases) {
    if (gone.has(from) || gone.has(to)) model.aliases.delete(key);
  }
  return { nodesDeleted: step.fileNodes + removed.length, removed };
}

// ── C-STORE INV-31 (BMO-203, controller decisions 353, 353a): no read loses rows to a reply cap ──
// Every read below answers more rows than 50, the RESULTSET_SIZE of the FalkorDB this suite also
// runs on (src/falkor/reply-cap.integration.test.ts), so a store that let FalkorDB cut a reply
// fails here. Expected values come from the fixtures and the shapes above, never from a run.
const MANY = 120;
const SOME = 60;
const pad = (i: number): string => String(i).padStart(3, '0');
const indexes = (n: number): number[] => Array.from({ length: n }, (_, i) => i);
const BIG = 'big.py';
const BIG_MOD = 'file:big.py:MODULE:$root';
const bigCall = (i: number): string => `file:big.py:CALL:$root:${String(i)}`;
const bigSym = (i: number): string => `\`big.py\`/s${pad(i)}.`;
const BIG_FILE_ROW = codeHalf(BIG, { interface_hash: 'i9', loc: 999 });
const BIG_CODE: readonly NodeRow[] = [
  moduleRow(BIG_MOD, BIG, REV_A, 'big'),
  ...indexes(MANY).map((i) => callRow(bigCall(i), BIG, REV_A, `c${pad(i)}`)),
];
const BIG_SYMBOLS: readonly NodeRow[] = indexes(SOME).map((i) => sym(bigSym(i), 'variable'));
const BIG_EDGES: readonly EdgeRow[] = [
  ...indexes(MANY).map((i) => e('IN_SCOPE', CALL(bigCall(i)), MOD(BIG_MOD))),
  ...indexes(SOME).map((i) => e('DEFINES', MOD(BIG_MOD), SYM(bigSym(i)))),
  e('SOURCE_FILE', MOD(BIG_MOD), FILE(BIG)),
];
/** '.' holding big.py, as the walker writes it. */
const BIG_TREE = mergeFs({
  directories: [dirRow('.')],
  files: [fsFile(BIG, REV_A)],
  links: [link('.', 'FILE', BIG)],
});
/** big.py's code: a MODULE, MANY CALLs in its scope, SOME SYMBOLs it DEFINES. */
const writeBig = (seq: number): WriteOp =>
  replace(BIG, seq, REV_A, [...BIG_CODE, ...BIG_SYMBOLS, BIG_FILE_ROW], BIG_EDGES);
/** big.py's FILE once BIG_TREE and writeBig(1) wrote it. */
const BIG_FILE_PROPERTIES: Properties = {
  ...fsFile(BIG, REV_A).properties,
  interface_hash: 'i9',
  loc: 999,
  status: 'ready',
  version: 1,
  extract_build: BUILD_1,
};
/** SOME files under '.', each with a MODULE once code-written. */
const someFile = (i: number): string => `f${pad(i)}.py`;
const someMod = (i: number): string => `file:${someFile(i)}:MODULE:$root`;
const SOME_TREE = (rev: string): WriteOp =>
  mergeFs({
    directories: [dirRow('.')],
    files: indexes(SOME).map((i) => fsFile(someFile(i), rev)),
    links: indexes(SOME).map((i) => link('.', 'FILE', someFile(i))),
  });
const writeSome = (i: number, seq: number): WriteOp =>
  replace(
    someFile(i),
    seq,
    REV_B,
    [
      moduleRow(someMod(i), someFile(i), REV_B, 'm'),
      codeHalf(someFile(i), { interface_hash: 'h', loc: 1 }),
    ],
    [e('SOURCE_FILE', MOD(someMod(i)), FILE(someFile(i)))],
  );

/** The INV-31 fixtures, for the small-cap suite's own cases (src/falkor/reply-cap.integration.test.ts). */
export const replyCapFixtures = { MANY, SOME, BIG, BIG_TREE, writeBig } as const;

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
    /** Schema version 15: the root requires lib (declared by pkg/) and yaml; pkg/ yaml and zod. */
    const seedManifests = async (): Promise<void> => {
      await store.write(MANIFEST_TREE);
      await store.write(writeManifest(ROOT_PJ, 1, REV_M, P_ROOT, [P_LIB, P_YAML]));
      await store.write(writeManifest(PKG_PJ, 1, REV_M, P_LIB, [P_YAML, P_ZOD]));
    };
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
          properties: {
            ...A_FILE_FS,
            interface_hash: 'i1',
            loc: 3,
            status: 'ready',
            version: 1,
            extract_build: BUILD_1,
          },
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

    const orphanA = async () => {
      await seed();
      const before = await store.fileStates();
      const held = before.find((s) => s.file === 'a.py');
      if (held === undefined) throw new Error('seed holds a.py');
      await store.write(mergeFs({ removals: [wp('a.py')] }));
      return { before, held };
    };

    // Decision 291 (sprint 89g): a merge-filesystem removal takes a file's FILE alone; its code goes
    // by the delete-file after it. A run that dies between the two leaves code nodes with no FILE,
    // and fileStates is how index and verify find them: a row for the path they name, seq -1,
    // revision_id '', nodeCount their count. Expected values: the state before the removal.
    describe('code nodes whose FILE is gone (decision 291)', () => {
      it('fileStates reports their path: seq -1, revision empty, their count; the others unchanged', async () => {
        const { before, held } = await orphanA();
        expect(await fileOf('a.py')).toBeUndefined();
        expect(await store.fileStates()).toEqual([
          { file: 'a.py', seq: -1, revision_id: '', nodeCount: held.nodeCount },
          ...before.filter((s) => s.file !== 'a.py'),
        ]);
      });

      it('a delete-file of their path removes them and the row', async () => {
        const { before } = await orphanA();
        expect((await store.write(del('a.py', 2))).applied).toBe(true);
        expect(await store.fileStates()).toEqual(before.filter((s) => s.file !== 'a.py'));
        expect((await store.readFile(wp('a.py'))).nodes).toEqual([]);
      });

      it('their FILE back, edited, and a replace-file: one row, its nodes replaced, never doubled', async () => {
        const { before, held } = await orphanA();
        await store.write(
          mergeFs({ files: [fsFile('a.py', REV_A2)], links: [link('.', 'FILE', 'a.py')] }),
        );
        // The edit drops f and adds g: an orphan the replace-file left behind would still be f.
        expect(
          (
            await store.write(
              replace(
                'a.py',
                2,
                REV_A2,
                [moduleRow(A_MOD, 'a.py', REV_A2, 'a'), methodRow(A_G, 'a.py', REV_A2, 'g')],
                [e('DECLARES', MOD(A_MOD), METHOD(A_G))],
              ),
            )
          ).applied,
        ).toBe(true);
        const code = (await store.readFile(wp('a.py'))).nodes.filter((n) => n.label !== 'FILE');
        expect(code.map((n) => n.key).toSorted()).toEqual([A_G, A_MOD].toSorted());
        expect(await store.fileStates()).toEqual(
          before.map((s) =>
            s.file === 'a.py' ? { ...held, seq: 2, revision_id: REV_A2, nodeCount: 2 } : s,
          ),
        );
      });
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

    // Schema version 15 (ND-17): the PACKAGE sweep. A PACKAGE is never file-owned; a write removes
    // one it touched (an end of an edge it removed, or a row of the op) and left with no incoming
    // edge, names it in removedPackageIds (sorted by code unit) and counts it in nodesDeleted.
    describe('the PACKAGE sweep (schema version 15, ND-17)', () => {
      it('a manifest write keeps every PACKAGE an edge reaches, and sweeps none', async () => {
        await store.write(MANIFEST_TREE);
        const receipt = await store.write(writeManifest(ROOT_PJ, 1, REV_M, P_ROOT, [P_YAML]));
        expect(receipt).toMatchObject({ applied: true, statementCount: 1, nodesDeleted: 0 });
        expect(receipt.removedPackageIds).toBeUndefined();
        expect(receipt.removedSymbolIds).toBeUndefined();
        expect(sorted(await store.nodeKeys('PACKAGE'))).toEqual(sorted([P_ROOT, P_YAML]));
        expect(await h.readNode('PACKAGE', P_YAML)).toStrictEqual({
          purl: P_YAML,
          ecosystem: 'npm',
          name: 'yaml',
        });
      });

      it('dropping a requirement sweeps an external PACKAGE nothing else requires; one another manifest requires stays', async () => {
        await seedManifests();
        // pkg/ drops yaml and zod: zod has no other edge in, yaml still has the root's REQUIRES.
        const receipt = await store.write(writeManifest(PKG_PJ, 2, REV_M2, P_LIB, []));
        expect(receipt).toMatchObject({
          applied: true,
          statementCount: 1,
          nodesDeleted: 2,
          removedPackageIds: [P_ZOD],
        });
        expect(receipt.removedSymbolIds).toBeUndefined();
        expect(sorted(await store.nodeKeys('PACKAGE'))).toEqual(sorted([P_ROOT, P_LIB, P_YAML]));
        expect(store.auditLog().at(-1)?.nodesDeleted).toBe(2);
      });

      it('deleting a manifest sweeps the PACKAGEs only it reached, sorted by code unit; a PACKAGE another manifest requires stays though no one declares it', async () => {
        await seedManifests();
        // pkg/ goes: its MANIFEST, then zod (only pkg/ required it). lib loses its declarer but the
        // root still requires it; yaml keeps the root's edge.
        const gone = await store.write(del(PKG_PJ, 2));
        expect(gone).toMatchObject({
          applied: true,
          statementCount: 1,
          nodesWritten: 0,
          edgesWritten: 0,
          nodesDeleted: 2,
          removedPackageIds: [P_ZOD],
        });
        expect(sorted(await store.nodeKeys('PACKAGE'))).toEqual(sorted([P_ROOT, P_LIB, P_YAML]));
        // The root goes too: every PACKAGE it reached is now unreached, removed in code-unit order.
        const root = await store.write(del(ROOT_PJ, 2));
        expect(root).toMatchObject({
          applied: true,
          statementCount: 1,
          nodesDeleted: 4,
          removedPackageIds: [P_LIB, P_ROOT, P_YAML],
        });
        expect(store.auditLog().at(-1)?.nodesDeleted).toBe(4);
        expect(await store.nodeKeys('PACKAGE')).toEqual([]);
      });

      it("a replace-file's own PACKAGE row that no edge reaches goes in the same write", async () => {
        await store.write(MANIFEST_TREE);
        const op = writeManifest(ROOT_PJ, 1, REV_M, P_ROOT, []);
        const receipt = await store.write({ ...op, nodes: [...op.nodes, packageRow(P_ZOD)] });
        expect(receipt).toMatchObject({
          applied: true,
          statementCount: 1,
          nodesDeleted: 1,
          removedPackageIds: [P_ZOD],
        });
        expect(await store.nodeKeys('PACKAGE')).toEqual([P_ROOT]);
      });

      it('an IMPORTS_PACKAGE from a code file keeps a PACKAGE no manifest requires; the code file going sweeps it', async () => {
        await store.write(MANIFEST_TREE);
        await store.write(TREE);
        await store.write(writeManifest(ROOT_PJ, 1, REV_M, P_ROOT, []));
        const A_IMP = 'file:a.py:IMPORT:$root:0';
        const aImportRow: NodeRow = {
          label: 'IMPORT',
          key: A_IMP,
          properties: { source_text: 'import yaml', is_type_only: false, ...common('a.py', REV_A) },
        };
        await store.write(
          replace(
            'a.py',
            1,
            REV_A,
            [moduleRow(A_MOD, 'a.py', REV_A, 'a'), aImportRow, packageRow(P_YAML)],
            [e('DECLARES', MOD(A_MOD), IMP(A_IMP)), e('IMPORTS_PACKAGE', IMP(A_IMP), PKG(P_YAML))],
          ),
        );
        expect(sorted(await store.nodeKeys('PACKAGE'))).toEqual(sorted([P_ROOT, P_YAML]));
        expect(await store.write(del('a.py', 2))).toMatchObject({
          applied: true,
          removedPackageIds: [P_YAML],
        });
        expect(await store.nodeKeys('PACKAGE')).toEqual([P_ROOT]);
      });

      it('a write that sweeps a SYMBOL and a PACKAGE names each in its own list, and counts both', async () => {
        await seed();
        await store.write(MANIFEST_TREE);
        const A_IMP = 'file:a.py:IMPORT:$root:0';
        const aImportRow: NodeRow = {
          label: 'IMPORT',
          key: A_IMP,
          properties: {
            source_text: 'import yaml',
            is_type_only: false,
            ...common('a.py', REV_A2),
          },
        };
        await store.write(
          replace(
            'a.py',
            2,
            REV_A2,
            [...aRows(REV_A2), aImportRow, packageRow(P_YAML)],
            [
              ...A_EDGES,
              e('DECLARES', MOD(A_MOD), IMP(A_IMP)),
              e('IMPORTS_PACKAGE', IMP(A_IMP), PKG(P_YAML)),
            ],
          ),
        );
        // a.py drops f (S_A loses its DEFINES; S_F keeps b.py's CALLS) and the import.
        const receipt = await store.write(
          replace(
            'a.py',
            3,
            REV_A,
            [moduleRow(A_MOD, 'a.py', REV_A, 'a'), methodRow(A_G, 'a.py', REV_A, 'g')],
            [e('DECLARES', MOD(A_MOD), METHOD(A_G))],
          ),
        );
        expect(receipt).toMatchObject({
          applied: true,
          nodesDeleted: 5,
          removedSymbolIds: [S_A],
          removedPackageIds: [P_YAML],
        });
      });

      // Review round two (U2): the findings named below.
      it('(3) an op PACKAGE row with no op edge stays while another file reaches it', async () => {
        await seedManifests();
        const op = writeManifest(PKG_PJ, 2, REV_M2, P_LIB, [P_ZOD]);
        const receipt = await store.write({ ...op, nodes: [...op.nodes, packageRow(P_YAML)] });
        expect(receipt).toMatchObject({ applied: true, statementCount: 1, nodesDeleted: 1 });
        expect(receipt.removedPackageIds).toBeUndefined();
        expect(await store.nodeKeys('PACKAGE')).toContain(P_YAML);
      });

      it('(4) a PACKAGE that is a candidate twice is removed and counted once', async () => {
        await store.write(MANIFEST_TREE);
        await store.write(writeManifest(ROOT_PJ, 1, REV_M, P_ROOT, [P_ZOD]));
        const op = writeManifest(ROOT_PJ, 2, REV_M2, P_ROOT, []);
        // The removed REQUIRES ends at zod and zod is a row of the op: one id, one deletion.
        const receipt = await store.write({ ...op, nodes: [...op.nodes, packageRow(P_ZOD)] });
        expect(receipt).toMatchObject({
          applied: true,
          nodesDeleted: 2,
          removedPackageIds: [P_ZOD],
        });
      });

      it('(5) removedPackageIds is in code-unit order, not a locale order', async () => {
        const P_UPPER = 'pkg:npm/Zod';
        await store.write(MANIFEST_TREE);
        await store.write(writeManifest(ROOT_PJ, 1, REV_M, P_ROOT, [P_UPPER, P_LIB, P_YAML]));
        expect(await store.write(del(ROOT_PJ, 2))).toMatchObject({
          applied: true,
          removedPackageIds: [P_UPPER, P_LIB, P_ROOT, P_YAML],
        });
      });

      it('(6) a delete-file whose PACKAGEs are all still reached names none', async () => {
        await seedManifests();
        await store.write(writeManifest(ROOT_PJ, 2, REV_M2, P_ROOT, [P_LIB, P_YAML, P_ZOD]));
        const receipt = await store.write(del(PKG_PJ, 2));
        expect(receipt).toMatchObject({ applied: true, statementCount: 1, nodesDeleted: 1 });
        expect(receipt.removedPackageIds).toBeUndefined();
      });

      it('(1) REQUIRES is one edge per group: a link change in one group applies, and dropping the other group alone keeps the PACKAGE', async () => {
        await store.write(MANIFEST_TREE);
        const dev = requires(ROOT_PJ, P_ZOD, 'devDependencies');
        await store.write(writeManifest(ROOT_PJ, 1, REV_M, P_ROOT, [P_ZOD], [dev]));
        const op = writeManifest(ROOT_PJ, 2, REV_M, P_ROOT, [P_ZOD], [dev]);
        const relinked: ReplaceOp = {
          ...op,
          edges: op.edges.map((edge) =>
            edge.type === 'REQUIRES' && edge.properties['group'] === 'dependencies'
              ? { ...edge, properties: { ...edge.properties, link: 'workspace' } }
              : edge,
          ),
        };
        expect(await store.write(relinked)).toMatchObject({ applied: true });
        expect(await store.write({ ...relinked, seq: 3 })).toMatchObject({
          applied: false,
          notApplied: { reason: 'revision-unchanged', revision_id: REV_M },
        });
        const devOnlyDropped = await store.write({
          ...relinked,
          seq: 4,
          edges: relinked.edges.filter(
            (edge) => !(edge.type === 'REQUIRES' && edge.properties['group'] === 'devDependencies'),
          ),
        });
        expect(devOnlyDropped).toMatchObject({ applied: true });
        expect(devOnlyDropped.removedPackageIds).toBeUndefined();
        expect(await store.nodeKeys('PACKAGE')).toContain(P_ZOD);
      });

      it('(2) IMPORTS_PACKAGE and DECLARES_PACKAGE take part in the same-revision comparison', async () => {
        await store.write(MANIFEST_TREE);
        await store.write(TREE);
        await store.write(writeManifest(ROOT_PJ, 1, REV_M, P_ROOT, []));
        const A_IMP = 'file:a.py:IMPORT:$root:0';
        const aImportRow: NodeRow = {
          label: 'IMPORT',
          key: A_IMP,
          properties: { source_text: 'import yaml', is_type_only: false, ...common('a.py', REV_A) },
        };
        const rows = [moduleRow(A_MOD, 'a.py', REV_A, 'a'), aImportRow];
        const declares = e('DECLARES', MOD(A_MOD), IMP(A_IMP));
        await store.write(replace('a.py', 1, REV_A, rows, [declares]));
        const linked = replace(
          'a.py',
          2,
          REV_A,
          [...rows, packageRow(P_YAML)],
          [declares, e('IMPORTS_PACKAGE', IMP(A_IMP), PKG(P_YAML))],
        );
        expect(await store.write(linked)).toMatchObject({ applied: true });
        expect(await store.write({ ...linked, seq: 3 })).toMatchObject({
          applied: false,
          notApplied: { reason: 'revision-unchanged' },
        });
        expect(await store.write(replace('a.py', 4, REV_A, rows, [declares]))).toMatchObject({
          applied: true,
          removedPackageIds: [P_YAML],
        });
        // The manifest's bytes are the same; it now declares lib, not root.
        expect(await store.write(writeManifest(ROOT_PJ, 2, REV_M, P_LIB, []))).toMatchObject({
          applied: true,
          removedPackageIds: [P_ROOT],
        });
      });

      it('a manifest replace-file at its stored revision applies when a REQUIRES link alone changed', async () => {
        await store.write(MANIFEST_TREE);
        await store.write(writeManifest(ROOT_PJ, 1, REV_M, P_ROOT, [P_LIB]));
        const op = writeManifest(ROOT_PJ, 2, REV_M, P_ROOT, [P_LIB]);
        // The bytes are the same; pkg/ now declares lib, so the link is workspace, not remote.
        const relinked: ReplaceOp = {
          ...op,
          edges: op.edges.map((edge) =>
            edge.type === 'REQUIRES'
              ? { ...edge, properties: { ...edge.properties, link: 'workspace' } }
              : edge,
          ),
        };
        expect(await store.write(relinked)).toMatchObject({ applied: true });
        const again = await store.write({ ...relinked, seq: 3 });
        expect(again).toMatchObject({
          applied: false,
          notApplied: { reason: 'revision-unchanged', revision_id: REV_M },
        });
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
        nodesWritten: 0,
        edgesWritten: 0,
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
        nodesWritten: 0,
        edgesWritten: 0,
        nodesDeleted: 10,
        removedSymbolIds: [C1, C2, C3, D1, D2, J, K1, S_A],
      });
      expect(sorted(await store.nodeKeys('SYMBOL'))).toEqual(sorted([S_F, S_B, E1, K2, K3]));
      // b.py's CALLS was S_F's last edge in: b.py's two code nodes, S_B, S_F, then what S_F reached.
      expect(await store.write(del('pkg/b.py', 2))).toMatchObject({
        applied: true,
        nodesWritten: 0,
        edgesWritten: 0,
        nodesDeleted: 7,
        removedSymbolIds: [E1, K2, K3, S_F, S_B],
      });
      expect(await store.nodeKeys('SYMBOL')).toEqual([]);
    });

    // BMO-158 (controller decisions 194b and 196): INV-25 as amended, the greatest fixpoint. D is
    // what the candidates reach over SYMBOL -> SYMBOL edges; a root is a SYMBOL of D with an edge in
    // from outside D; the SYMBOLs of D no root reaches go, a cycle or a self-loop among them too.
    it('a dead cycle and a dead self-loop go whole: nothing outside them reaches them (INV-25, decision 196)', async () => {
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
      // S_A and S_F lose their DEFINES. P and Q still hold each other and L itself, but no edge from
      // outside reaches any of them: a.py's MODULE and METHOD go, and all seven SYMBOLs.
      expect(await store.write(del('a.py', 2))).toMatchObject({
        applied: true,
        statementCount: 1,
        nodesWritten: 0,
        edgesWritten: 0,
        nodesDeleted: 9,
        removedSymbolIds: [L, P, Q, R1, R2, S_A, S_F],
      });
      expect(await store.nodeKeys('SYMBOL')).toEqual([]);
      expect(store.auditLog().map((a) => a.nodesDeleted)).toEqual([0, 9]);
    });

    it('a cycle a live reference reaches stays, with all it reaches; it goes when that reference goes (INV-25, decision 196)', async () => {
      await store.write(TREE);
      const links = [
        alias(S_A, P),
        alias(P, Q),
        alias(Q, P),
        alias(Q, R1),
        alias(P, L),
        alias(L, L),
        alias(S_A, R2),
        alias(R2, R2),
      ];
      await store.write(
        replace(
          'a.py',
          1,
          REV_A,
          [...aRows(REV_A), ...symbols([P, Q, R1, L, R2])],
          [...A_EDGES, ...links],
        ),
      );
      // b.py calls P: an edge into the cycle from a node that is no SYMBOL.
      await store.write(
        replace('pkg/b.py', 1, REV_B, B_ROWS, [
          e('DEFINES', MOD(B_MOD), SYM(S_B)),
          e('IN_SCOPE', CALL(B_CALL), MOD(B_MOD)),
          e('CALLS', CALL(B_CALL), SYM(P), { status: 'resolved' }),
          e('SOURCE_FILE', MOD(B_MOD), FILE('pkg/b.py')),
        ]),
      );
      // a.py goes: S_A and S_F lose their DEFINES, and only its own self-loop reaches R2. b.py's
      // CALLS still reaches P, so P, Q, R1 below Q and L below P stay.
      expect(await store.write(del('a.py', 2))).toMatchObject({
        applied: true,
        statementCount: 1,
        nodesWritten: 0,
        edgesWritten: 0,
        nodesDeleted: 5,
        removedSymbolIds: [R2, S_A, S_F],
      });
      expect(sorted(await store.nodeKeys('SYMBOL'))).toEqual(sorted([L, P, Q, R1, S_B]));
      // b.py goes: the cycle loses its one reference from outside and goes whole, L and R1 with it.
      expect(await store.write(del('pkg/b.py', 2))).toMatchObject({
        applied: true,
        statementCount: 1,
        nodesWritten: 0,
        edgesWritten: 0,
        nodesDeleted: 7,
        removedSymbolIds: [L, P, Q, R1, S_B],
      });
      expect(await store.nodeKeys('SYMBOL')).toEqual([]);
      expect(store.auditLog().map((a) => a.nodesDeleted)).toEqual([0, 0, 5, 7]);
    });

    it("the sweep's own work reaches no receipt and no audit entry: the counts are the op's (INV-8, decision 196)", async () => {
      await store.write(TREE);
      // Every row and edge new, no FILE row: the op's counts and what a server created agree.
      const rows = [
        moduleRow(A_MOD, 'a.py', REV_A, 'a'),
        sym(S_A, 'module'),
        ...symbols([P, Q, R1, L]),
      ];
      const edges = [
        e('DEFINES', MOD(A_MOD), SYM(S_A)),
        e('SOURCE_FILE', MOD(A_MOD), FILE('a.py')),
        alias(S_A, P),
        alias(P, Q),
        alias(Q, P),
        alias(Q, R1),
        alias(L, L),
      ];
      // Only L's own self-loop reaches L: it goes in the same write.
      expect(await store.write(replace('a.py', 1, REV_A, rows, edges))).toMatchObject({
        applied: true,
        statementCount: 1,
        nodesWritten: 6,
        edgesWritten: 7,
        nodesDeleted: 1,
        removedSymbolIds: [L],
      });
      // a.py goes: its MODULE, then S_A and all it reached, the P-Q cycle included.
      expect(await store.write(del('a.py', 2))).toMatchObject({
        applied: true,
        statementCount: 1,
        nodesWritten: 0,
        edgesWritten: 0,
        nodesDeleted: 5,
        removedSymbolIds: [P, Q, R1, S_A],
      });
      expect(store.auditLog().map((a) => [a.scope, a.nodesDeleted, a.calledBy])).toEqual([
        [{ kind: 'file', file: 'a.py' }, 1, 'replace-file'],
        [{ kind: 'file', file: 'a.py' }, 5, 'delete-file'],
      ]);
    });

    it('the sweep equals a naive model of INV-25 over random alias graphs (decision 196b)', async () => {
      const cases = aliasCases(ALIAS_CASES, ALIAS_SEED);
      await store.write(
        mergeFs({
          directories: [dirRow('.')],
          files: cases.flatMap((c) => [fsFile(c.aFile, REV_A), fsFile(c.bFile, REV_B)]),
          links: cases.flatMap((c) => [link('.', 'FILE', c.aFile), link('.', 'FILE', c.bFile)]),
        }),
      );
      const model = newAliasModel();
      const tally = { deadCycle: 0, liveCycle: 0, deadSelfLoop: 0, chained: 0, keptAll: 0 };
      const want: unknown[] = [];
      const got: unknown[] = [];
      for (const c of cases) {
        for (const step of aliasSteps(c)) {
          const expected = modelWrite(model, step, tally);
          want.push({ case: c.index, step: step.name, ...expected });
          // oxlint-disable-next-line no-await-in-loop -- each write lands on what the last one left
          const receipt = await store.write(step.op);
          got.push({
            case: c.index,
            step: step.name,
            nodesDeleted: receipt.nodesDeleted,
            removed: receipt.removedSymbolIds ?? [],
          });
        }
      }
      // Anti-vacuity, from the model alone: the draws hold every shape the rule turns on.
      expect(Object.entries(tally).filter(([, n]) => n < 3)).toEqual([]);
      expect(got).toEqual(want);
      expect(sorted(await store.nodeKeys('SYMBOL'))).toEqual(sorted([...model.symbols]));
    }, 60_000);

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

    it('readAll with nothing written: seq -1, no node, no edge (decision 198a)', async () => {
      expect(await h.readAll()).toStrictEqual({ seq: -1, nodes: [], edges: [] });
    });

    it('readAll gives every node and edge the writes left, as MemoryStore holds them, and none of the store bookkeeping (decision 198a)', async () => {
      await seed();
      expect(ordered(await h.readAll())).toStrictEqual(ordered(seedWithout(new Set())));
    });

    it('readAll after a delete-file: the subgraph and the SYMBOL it swept are gone, the FILE keeps its properties (decision 198a, INV-25)', async () => {
      await seed();
      await store.write(del('a.py', 2));
      // S_F stays: b.py's CALLS still targets it.
      expect(ordered(await h.readAll())).toStrictEqual(
        ordered(seedWithout(new Set([A_MOD, A_F, S_A]))),
      );
    });

    it('readAll after removals: the entries go with every edge touching them, the code tier stays (decision 198a, decision 178)', async () => {
      await seed();
      await store.write(mergeFs({ removals: [wp('pkg')] }));
      expect(ordered(await h.readAll())).toStrictEqual(
        ordered(seedWithout(new Set([dirId('pkg'), fileId('pkg/b.py')]))),
      );
    });

    it('readAll is isolated: changing what it returned changes nothing stored (decision 198a)', async () => {
      await seed();
      const first = await h.readAll();
      for (const node of first.nodes) Object.assign(node.data ?? {}, { path: 'changed' });
      for (const edge of first.edges) Object.assign(edge, { target: 'changed' });
      Reflect.set(first.nodes, first.nodes.length, gnode('extra', 'TAG', { name: 'extra' }));
      expect(ordered(await h.readAll())).toStrictEqual(ordered(seedWithout(new Set())));
    });

    // ── controller decision 200 (sprint 83): FalkorStore decides a file op's outcome inside its
    // one statement; every outcome stays MemoryStore's (decisions 98, 138, 148, 155; INV-24) ──

    /** TREE, a.py at seq 1, b.py with its whole resolve output at seq 2. */
    const seedResolved = async (): Promise<void> => {
      await store.write(TREE);
      await store.write(writeA(1));
      expect((await store.write(resolvedB(2))).applied).toBe(true);
    };

    it('the same revision and resolve output again: revision-unchanged, the seq advanced, nothing else written (decisions 98, 138, 148)', async () => {
      await seedResolved();
      const before = ordered(await h.readAll());
      // INV-8: the setup's two replace-files are audited; an answer that is no write adds nothing.
      const audit = store.auditLog();
      // Edge rows merge as the write merges them, null-pruned, key order aside; a carrier property
      // that is null is no carrier, and a node holding none is left out (decision 148).
      const op = resolvedB(
        3,
        {
          target_module: ['', 'a.py'],
          resolution_reason: ['', 'name-not-exported'],
          resolution_status: ['', 'unresolved'],
        },
        [
          e('IMPORTS', IMP(B_IMPORT), SYM(S_F), { status: 'resolved', reason: null }),
          // Merged in order, a later value over an earlier, a null over nothing: { status: 'resolved' }.
          e('CALLS', CALL(B_CALL), SYM(S_F), { status: 'ambiguous' }),
          e('CALLS', CALL(B_CALL), SYM(S_F), { status: 'resolved' }),
          e('CALLS', CALL(B_CALL), SYM(S_F), { confidence: null, status: null }),
        ],
        [],
        { resolution_status: null, resolution_reason: null },
      );
      expectNotApplied(await store.write(op), {
        reason: 'revision-unchanged',
        revision_id: REV_B,
      });
      expect((await stateOf('pkg/b.py'))?.seq).toBe(3);
      expect(ordered(await h.readAll())).toStrictEqual(before);
      expect(store.auditLog()).toEqual(audit);
    });

    // Each op below has b.py's revision and differs from what is stored in its resolve output
    // alone, so each is written: applied, FILE.version 2, its resolve edges as the op gives them.
    const written: readonly (readonly [string, () => WriteOp, readonly string[]])[] = [
      [
        'a stored resolve edge the op drops (decision 138)',
        () => resolvedB(3, CARRIER, [IMPORTS_F]),
        [`IMPORTS ${B_IMPORT} -> ${S_F}`],
      ],
      [
        'a resolve edge the op adds (decision 138)',
        () =>
          resolvedB(3, CARRIER, [
            CALLS_F,
            IMPORTS_F,
            e('IMPORTS', IMP(B_IMPORT), SYM(S_A), { status: 'resolved' }),
          ]),
        [
          `CALLS ${B_CALL} -> ${S_F}`,
          `IMPORTS ${B_IMPORT} -> ${S_A}`,
          `IMPORTS ${B_IMPORT} -> ${S_F}`,
        ],
      ],
      [
        'a LOADS edge the op adds, to the module a.py (BMO-204: LOADS is a resolve edge)',
        () => resolvedB(3, CARRIER, [CALLS_F, IMPORTS_F, e('LOADS', IMP(B_IMPORT), SYM(S_A), {})]),
        [
          `CALLS ${B_CALL} -> ${S_F}`,
          `IMPORTS ${B_IMPORT} -> ${S_F}`,
          `LOADS ${B_IMPORT} -> ${S_A}`,
        ],
      ],
      [
        'the same source and type to another target (decision 138)',
        () =>
          resolvedB(3, CARRIER, [
            e('CALLS', CALL(B_CALL), SYM(S_A), { status: 'resolved' }),
            IMPORTS_F,
          ]),
        [`CALLS ${B_CALL} -> ${S_A}`, `IMPORTS ${B_IMPORT} -> ${S_F}`],
      ],
      [
        'one resolve edge property changed (decision 138)',
        () =>
          resolvedB(3, CARRIER, [
            CALLS_F,
            e('IMPORTS', IMP(B_IMPORT), SYM(S_F), { status: 'ambiguous' }),
          ]),
        [`CALLS ${B_CALL} -> ${S_F}`, `IMPORTS ${B_IMPORT} -> ${S_F}`],
      ],
      [
        'a property the stored edge lacks (decision 138)',
        () =>
          resolvedB(3, CARRIER, [
            e('CALLS', CALL(B_CALL), SYM(S_F), { status: 'resolved', confidence: 0.5 }),
            IMPORTS_F,
          ]),
        [`CALLS ${B_CALL} -> ${S_F}`, `IMPORTS ${B_IMPORT} -> ${S_F}`],
      ],
      [
        'one carrier list entry changed (decision 148)',
        () => resolvedB(3, { ...CARRIER, resolution_reason: ['', 'module-not-found'] }),
        [`CALLS ${B_CALL} -> ${S_F}`, `IMPORTS ${B_IMPORT} -> ${S_F}`],
      ],
      [
        'the carrier dropped (decision 148)',
        () => resolvedB(3, {}),
        [`CALLS ${B_CALL} -> ${S_F}`, `IMPORTS ${B_IMPORT} -> ${S_F}`],
      ],
      [
        'one carrier property dropped, the others kept (decisions 148, 155)',
        () =>
          resolvedB(3, {
            resolution_status: ['', 'unresolved'],
            resolution_reason: ['', 'name-not-exported'],
          }),
        [`CALLS ${B_CALL} -> ${S_F}`, `IMPORTS ${B_IMPORT} -> ${S_F}`],
      ],
      [
        'target_module alone changed (decision 155)',
        () => resolvedB(3, { ...CARRIER, target_module: ['', 'b.py'] }),
        [`CALLS ${B_CALL} -> ${S_F}`, `IMPORTS ${B_IMPORT} -> ${S_F}`],
      ],
      [
        'resolution_status alone changed (decision 148)',
        () => resolvedB(3, { ...CARRIER, resolution_status: ['unresolved', 'unresolved'] }),
        [`CALLS ${B_CALL} -> ${S_F}`, `IMPORTS ${B_IMPORT} -> ${S_F}`],
      ],
      [
        'a carrier on a node that held none (decision 148)',
        () =>
          resolvedB(3, CARRIER, undefined, [], {
            resolution_status: 'unresolved',
            resolution_reason: 'no-definition',
          }),
        [`CALLS ${B_CALL} -> ${S_F}`, `IMPORTS ${B_IMPORT} -> ${S_F}`],
      ],
    ];
    // Round two (review): LOADS on the stored side of decision 138's comparison too (BMO-204). b.py
    // stored with a LOADS edge: the same op again is revision-unchanged; one without it is written,
    // and the store then holds no LOADS (a.py's module SYMBOL stays: a.py's MODULE DEFINES it).
    it('a stored LOADS edge: its replay is revision-unchanged, an op dropping it is written (BMO-204)', async () => {
      const withLoads = (seq: number) =>
        resolvedB(seq, CARRIER, [CALLS_F, IMPORTS_F, e('LOADS', IMP(B_IMPORT), SYM(S_A), {})]);
      await store.write(TREE);
      await store.write(writeA(1));
      expect((await store.write(withLoads(2))).applied).toBe(true);
      const before = ordered(await h.readAll());
      expectNotApplied(await store.write(withLoads(3)), {
        reason: 'revision-unchanged',
        revision_id: REV_B,
      });
      expect(ordered(await h.readAll())).toStrictEqual(before);
      expect(await store.write(resolvedB(4))).toMatchObject({ applied: true, statementCount: 1 });
      const { edges } = await store.readFile(wp('pkg/b.py'));
      expect(edgeLines(edges.filter((edge) => RESOLVE_TYPES.has(edge.type)))).toEqual([
        `CALLS ${B_CALL} -> ${S_F}`,
        `IMPORTS ${B_IMPORT} -> ${S_F}`,
      ]);
      expect(await store.nodeKeys('SYMBOL')).toContain(S_A);
    });

    it.each(written)('the same revision with %s: written', async (_name, op, resolveLines) => {
      await seedResolved();
      expect(await store.write(op())).toMatchObject({ applied: true, statementCount: 1 });
      expect((await fileOf('pkg/b.py'))?.properties['version']).toBe(2);
      expect((await stateOf('pkg/b.py'))?.seq).toBe(3);
      const { edges } = await store.readFile(wp('pkg/b.py'));
      expect(edgeLines(edges.filter((edge) => RESOLVE_TYPES.has(edge.type)))).toEqual(resolveLines);
    });

    // Sprint 89c (controller decisions 272, 273): IMPORT.target_symbol and a TYPE_DECL's four base
    // lists are resolve output too (the resolution carrier). A same-revision write that adds, changes or
    // drops any one of them is written, the store then holds the op's values, and its replay is
    // revision-unchanged. Expected values from C-STORE INV-26's carrier rule, by hand.
    const BASES: Properties = {
      base_resolution_status: ['resolved', 'unresolved'],
      base_resolution_reason: ['', 'no-definition'],
      base_target_symbol: [S_A, ''],
      base_target_module: ['', 'a.py'],
    };
    const NEW_KEYS = [
      'target_symbol',
      'base_resolution_status',
      'base_resolution_reason',
      'base_target_symbol',
      'base_target_module',
    ];
    const carried: readonly (readonly [
      string,
      readonly [Properties, Properties | undefined],
      readonly [Properties, Properties | undefined],
    ])[] = [
      [
        'target_symbol added',
        [CARRIER, undefined],
        [{ ...CARRIER, target_symbol: [S_F, ''] }, undefined],
      ],
      [
        'one target_symbol entry changed',
        [{ ...CARRIER, target_symbol: [S_F, ''] }, undefined],
        [{ ...CARRIER, target_symbol: ['', ''] }, undefined],
      ],
      [
        'target_symbol dropped',
        [{ ...CARRIER, target_symbol: [S_F, ''] }, undefined],
        [CARRIER, undefined],
      ],
      ['a base carrier added', [CARRIER, {}], [CARRIER, BASES]],
      [
        'base_resolution_status alone changed',
        [CARRIER, BASES],
        [CARRIER, { ...BASES, base_resolution_status: ['resolved', 'ambiguous'] }],
      ],
      [
        'base_resolution_reason alone changed',
        [CARRIER, BASES],
        [CARRIER, { ...BASES, base_resolution_reason: ['', 'no-resolver'] }],
      ],
      [
        'base_target_symbol alone changed',
        [CARRIER, BASES],
        [CARRIER, { ...BASES, base_target_symbol: [S_F, ''] }],
      ],
      [
        'base_target_module alone changed',
        [CARRIER, BASES],
        [CARRIER, { ...BASES, base_target_module: ['', ''] }],
      ],
      ['the base carrier dropped', [CARRIER, BASES], [CARRIER, {}]],
    ];
    it.each(carried)(
      'the same revision with %s (decisions 272, 273): written, held, and its replay revision-unchanged',
      async (_name, [seedImp, seedBases], [opImp, opBases]) => {
        await store.write(TREE);
        await store.write(writeA(1));
        expect((await store.write(bWith(2, seedImp, seedBases))).applied).toBe(true);
        expect(await store.write(bWith(3, opImp, opBases))).toMatchObject({ applied: true });
        const held = (await store.readFile(wp('pkg/b.py'))).nodes;
        const newKeysOf = (key: string): Properties =>
          Object.fromEntries(
            Object.entries(held.find((row) => row.key === key)?.properties ?? {}).filter(([k]) =>
              NEW_KEYS.includes(k),
            ),
          );
        expect(newKeysOf(B_IMPORT)).toStrictEqual(
          Object.fromEntries(Object.entries(opImp).filter(([k]) => NEW_KEYS.includes(k))),
        );
        expect(newKeysOf(B_TYPE)).toStrictEqual(opBases ?? {});
        expectNotApplied(await store.write(bWith(4, opImp, opBases)), {
          reason: 'revision-unchanged',
          revision_id: REV_B,
        });
      },
    );

    it('rows and edges outside the resolve output play no part: still revision-unchanged (decision 148)', async () => {
      await seedResolved();
      const before = ordered(await h.readAll());
      const op = resolvedB(3, CARRIER, undefined, [], { args_count: 4, range: '2:0-2:9' });
      const changed = { ...op, edges: op.edges.filter((edge) => edge.type !== 'IN_SCOPE') };
      expectNotApplied(await store.write(changed), {
        reason: 'revision-unchanged',
        revision_id: REV_B,
      });
      expect(ordered(await h.readAll())).toStrictEqual(before);
    });

    it('a carrier holding some of the three properties, again: revision-unchanged (decisions 148, 155)', async () => {
      await store.write(TREE);
      await store.write(writeA(1));
      // The CALL's carrier has no target_module: an absent property equals an absent one.
      const partial = { resolution_status: 'unresolved', resolution_reason: 'no-definition' };
      expect((await store.write(resolvedB(2, CARRIER, undefined, [], partial))).applied).toBe(true);
      const before = ordered(await h.readAll());
      expectNotApplied(await store.write(resolvedB(3, CARRIER, undefined, [], partial)), {
        reason: 'revision-unchanged',
        revision_id: REV_B,
      });
      expect((await stateOf('pkg/b.py'))?.seq).toBe(3);
      expect(ordered(await h.readAll())).toStrictEqual(before);
    });

    it('a resolve edge is its source, type, target and every property: from any node of the file, INHERITS_FROM included (decision 138)', async () => {
      await store.write(TREE);
      await store.write(writeA(1));
      const rows = [typeDeclRow, callRow(B_CALL2, 'pkg/b.py', REV_B, 'f')];
      const inherits = e('INHERITS_FROM', TD(B_TYPE), SYM(S_A), { relation: 'extends' });
      const calls2 = (properties: Properties): EdgeRow =>
        e('CALLS', CALL(B_CALL2), SYM(S_F), properties);
      const steps: readonly (readonly [string, WriteOp, string, number, readonly string[]])[] = [
        [
          'the first write',
          resolvedB(2, CARRIER, [CALLS_F, IMPORTS_F, inherits], rows),
          'applied',
          1,
          [
            `CALLS ${B_CALL} -> ${S_F}`,
            `IMPORTS ${B_IMPORT} -> ${S_F}`,
            `INHERITS_FROM ${B_TYPE} -> ${S_A}`,
          ],
        ],
        [
          'the same again',
          resolvedB(3, CARRIER, [CALLS_F, IMPORTS_F, inherits], rows),
          'revision-unchanged',
          1,
          [
            `CALLS ${B_CALL} -> ${S_F}`,
            `IMPORTS ${B_IMPORT} -> ${S_F}`,
            `INHERITS_FROM ${B_TYPE} -> ${S_A}`,
          ],
        ],
        [
          'the CALLS edge from the other CALL, as like as it can be',
          resolvedB(
            4,
            CARRIER,
            [calls2({ status: 'resolved', confidence: 0.5 }), IMPORTS_F, inherits],
            rows,
          ),
          'applied',
          2,
          [
            `CALLS ${B_CALL2} -> ${S_F}`,
            `IMPORTS ${B_IMPORT} -> ${S_F}`,
            `INHERITS_FROM ${B_TYPE} -> ${S_A}`,
          ],
        ],
        [
          'a property the stored edge holds, dropped',
          resolvedB(5, CARRIER, [calls2({ status: 'resolved' }), IMPORTS_F, inherits], rows),
          'applied',
          3,
          [
            `CALLS ${B_CALL2} -> ${S_F}`,
            `IMPORTS ${B_IMPORT} -> ${S_F}`,
            `INHERITS_FROM ${B_TYPE} -> ${S_A}`,
          ],
        ],
        [
          'the INHERITS_FROM edge dropped',
          resolvedB(6, CARRIER, [calls2({ status: 'resolved' }), IMPORTS_F], rows),
          'applied',
          4,
          [`CALLS ${B_CALL2} -> ${S_F}`, `IMPORTS ${B_IMPORT} -> ${S_F}`],
        ],
      ];
      const seen: unknown[] = [];
      for (const [step, op] of steps) {
        // oxlint-disable-next-line no-await-in-loop -- each write runs on the graph the last left
        const receipt = await store.write(op);
        // oxlint-disable-next-line no-await-in-loop -- read after that write
        const { edges } = await store.readFile(wp('pkg/b.py'));
        seen.push([
          step,
          receipt.applied ? 'applied' : receipt.notApplied?.reason,
          // oxlint-disable-next-line no-await-in-loop -- read after that write
          (await fileOf('pkg/b.py'))?.properties['version'],
          edgeLines(edges.filter((edge) => RESOLVE_TYPES.has(edge.type))),
        ]);
      }
      expect(seen).toEqual(
        steps.map(([step, , outcome, version, lines]) => [step, outcome, version, lines]),
      );
      expect((await stateOf('pkg/b.py'))?.seq).toBe(6);
    });

    it("an op the store refuses that carries another file's resolve edge or carrier: never this file's, so the refusal (decision 200)", async () => {
      await seedResolved();
      // a.py at seq 2 holds an IMPORT with b.py's very carrier and an IMPORTS edge into S_F.
      const A_IMPORT = 'file:a.py:IMPORT:$root:0';
      const importA = (carrier: Properties): NodeRow => ({
        label: 'IMPORT',
        key: A_IMPORT,
        properties: {
          source_text: 'from a import f, g',
          imported_names: ['f', 'g'],
          is_type_only: false,
          ...common('a.py', REV_A),
          ...carrier,
        },
      });
      const importsA = e('IMPORTS', IMP(A_IMPORT), SYM(S_F), { status: 'resolved' });
      const aWithImport = replace(
        'a.py',
        2,
        REV_A,
        [...aRows(REV_A), importA(CARRIER)],
        [...A_EDGES, importsA],
      );
      expect((await store.write(aWithImport)).applied).toBe(true);
      const before = ordered(await h.readAll());
      const audit = store.auditLog();
      // Each has b.py's revision, a resolve output the same size as b.py's, and a row of a.py's
      // (OWNERSHIP_VIOLATION in either store's validation). a.py's edge and carrier match what a.py
      // holds, never what b.py holds, so neither op is revision-unchanged.
      const edgeFromA = resolvedB(3, CARRIER, [CALLS_F, importsA], [importA({})]);
      const carrierOnA = resolvedB(3, {}, [CALLS_F, IMPORTS_F], [importA(CARRIER)]);
      expect([
        await rejection(store.write(edgeFromA)),
        await rejection(store.write(carrierOnA)),
      ]).toEqual(['OWNERSHIP_VIOLATION', 'OWNERSHIP_VIOLATION']);
      expect((await stateOf('pkg/b.py'))?.seq).toBe(2);
      expect(ordered(await h.readAll())).toStrictEqual(before);
      expect(store.auditLog()).toEqual(audit);
    });

    it('seq 0 is a seq: a file never code-written takes it, and then it is stale (INV-13)', async () => {
      await store.write(TREE);
      expect((await store.write(writeA(0))).applied).toBe(true);
      expectNotApplied(await store.write(writeA(0, REV_A2)), { reason: 'stale-seq', current: 0 });
      expectNotApplied(await store.write(del('a.py', 0)), { reason: 'stale-seq', current: 0 });
      expect((await store.write(del('pkg/b.py', 0))).applied).toBe(true);
      expect((await stateOf('a.py'))?.seq).toBe(0);
    });

    // BMO-266 (controller decision 510e): an ambiguous call has one CALLS edge per candidate, and the
    // watch re-resolves it at the same revision. Its stored edges are then exactly the op's.
    it('one CALL with several CALLS edges: each target is its own edge, and the set follows the op, up and down', async () => {
      await store.write(TREE);
      await store.write(writeA(1));
      const both = [callsLine(S_A), callsLine(S_F)].toSorted(order);
      const steps: readonly (readonly [string, readonly EdgeRow[], string, readonly string[]])[] = [
        ['two targets', [callsTo(S_A), callsTo(S_F)], 'applied', both],
        [
          'the same two, the other way round',
          [callsTo(S_F), callsTo(S_A)],
          'revision-unchanged',
          both,
        ],
        ['one dropped', [callsTo(S_F)], 'applied', [callsLine(S_F)]],
        ['one added', [callsTo(S_F), callsTo(S_A)], 'applied', both],
        [
          'one status changed',
          [callsTo(S_F, 'resolved'), callsTo(S_A)],
          'applied',
          [callsLine(S_A), callsLine(S_F, 'resolved')].toSorted(order),
        ],
        ['none left', [], 'applied', []],
      ];
      const seen: unknown[] = [];
      for (const [i, [step, calls]] of steps.entries()) {
        // oxlint-disable-next-line no-await-in-loop -- each write runs on the graph the last left
        const receipt = await store.write(resolvedB(i + 2, CARRIER, [...calls, IMPORTS_F]));
        // oxlint-disable-next-line no-await-in-loop -- read after that write
        const { edges } = await store.readFile(wp('pkg/b.py'));
        seen.push([
          step,
          receipt.applied ? 'applied' : receipt.notApplied?.reason,
          edges
            .filter((edge) => edge.type === 'CALLS' && edge.fromKey === B_CALL)
            .map(
              ({ toKey, properties: p }) =>
                `${toKey} ${String(p['status'])} ${String(p['confidence'])}`,
            )
            .toSorted(order),
        ]);
      }
      expect(seen).toEqual(steps.map(([step, , outcome, lines]) => [step, outcome, lines]));
    });

    it("an edge from another file into this file's SYMBOLs is never this file's (decision 138)", async () => {
      await seedResolved();
      // b.py's CALLS and IMPORTS end at S_F, which a.py defines; a.py's own resolve output is empty.
      expectNotApplied(await store.write(writeA(3)), {
        reason: 'revision-unchanged',
        revision_id: REV_A,
      });
      expect((await stateOf('a.py'))?.seq).toBe(3);
    });

    it('an op the store refuses is still answered stale-seq, revision-unchanged or no FILE first, in that order (decision 200)', async () => {
      await seedResolved();
      // A file-owned row naming another file: OWNERSHIP_VIOLATION in either store's validation.
      const stray = methodRow('file:pkg/b.py:METHOD:stray', 'a.py', REV_B, 'stray');
      const before = ordered(await h.readAll());
      // INV-8: the setup's two replace-files are audited; an answer that is no write adds nothing.
      const audit = store.auditLog();
      expectNotApplied(await store.write(resolvedB(2, CARRIER, undefined, [stray])), {
        reason: 'stale-seq',
        current: 2,
      });
      expectNotApplied(await store.write(resolvedB(4, CARRIER, undefined, [stray])), {
        reason: 'revision-unchanged',
        revision_id: REV_B,
      });
      expect((await stateOf('pkg/b.py'))?.seq).toBe(4);
      const strayC = methodRow('file:pkg/c.py:METHOD:stray', 'a.py', REV_B, 'stray');
      expect(await rejection(store.write(replace('pkg/c.py', 5, REV_B, [strayC])))).toBe(
        'WRITE_SHAPE_VIOLATION',
      );
      // Applied, so the refusal itself: nothing written, the seq where the last answer left it.
      expect(await rejection(store.write(resolvedB(5, CARRIER, [CALLS_F], [stray])))).toBe(
        'OWNERSHIP_VIOLATION',
      );
      expect((await stateOf('pkg/b.py'))?.seq).toBe(4);
      expect(await stateOf('pkg/c.py')).toBeUndefined();
      expect(ordered(await h.readAll())).toStrictEqual(before);
      expect(store.auditLog()).toEqual(audit);
    });

    // ── controller decisions 257, 258, 259 (sprint 89p): C-STORE INV-26 ──

    const fileData = async (path: string): Promise<unknown> =>
      (await h.readAll()).nodes.find((n) => n.id === makeNodeId({ form: 'file', path: wp(path) }))
        ?.data;

    it('an error replace-file over a ready FILE at its own revision: the code goes, the FILE says why and keeps nothing derived from code (INV-26)', async () => {
      // Round two (reviews A, B): a.py's FILE holds all three code-derived properties first.
      await store.write(TREE);
      const derived = { interface_hash: 'i1', loc: 3, indexed_at: '2026-12-04T00:00:00Z' };
      await store.write(
        replace('a.py', 1, REV_A, [...aCode(REV_A), codeHalf('a.py', derived)], A_EDGES),
      );
      await store.write(writeB(1));
      expect(await fileData('a.py')).toMatchObject(derived);
      // a.py's resolve output is empty both sides, at the same revision: only the status differs.
      const receipt = await store.write(errorA(2, 'runtime-unavailable: no addon'));
      expect(receipt).toMatchObject({
        applied: true,
        statementCount: 1,
        nodesDeleted: 3,
        removedSymbolIds: [S_A],
      });
      expect((await store.readFile(wp('a.py'))).nodes.map((n) => n.label)).toEqual(['FILE']);
      expect(await fileData('a.py')).toEqual({
        ...A_FS,
        extract_build: BUILD_1,
        status: 'error',
        error_reason: 'runtime-unavailable: no addon',
        version: 2,
      });
      expect(await stateOf('a.py')).toEqual({
        file: 'a.py',
        seq: 2,
        revision_id: REV_A,
        nodeCount: 0,
      });
      // b.py's CALLS still reaches S_F, so S_F stays (INV-25); b.py is untouched.
      expect((await store.readFile(wp('pkg/b.py'))).nodes).toHaveLength(3);
      expect((await h.readNode('SYMBOL', S_F))?.['fqn']).toBe(S_F);
    });

    it('a good replace-file at the revision an error FILE holds is written: ready, no error_reason, the code back (INV-26, decision 258.2)', async () => {
      await store.write(TREE);
      await store.write(writeA(1));
      await store.write(errorA(2, 'runtime-unavailable: no addon'));
      expect((await store.write(writeA(3))).applied).toBe(true);
      expect(await fileData('a.py')).toEqual({
        ...A_FS,
        extract_build: BUILD_1,
        interface_hash: 'i1',
        loc: 3,
        status: 'ready',
        version: 3,
      });
      expect((await store.readFile(wp('a.py'))).nodes.map((n) => n.label).toSorted(order)).toEqual([
        'FILE',
        'METHOD',
        'MODULE',
      ]);
    });

    it('an error replace-file again: the same reason is revision-unchanged, another reason or none is written (INV-26)', async () => {
      await store.write(TREE);
      expect((await store.write(errorA(1, 'r1'))).applied).toBe(true);
      expectNotApplied(await store.write(errorA(2, 'r1')), {
        reason: 'revision-unchanged',
        revision_id: REV_A,
      });
      expect((await stateOf('a.py'))?.seq).toBe(2);
      expect((await store.write(errorA(3, 'r2'))).applied).toBe(true);
      expect(await fileData('a.py')).toEqual({
        ...A_FS,
        extract_build: BUILD_1,
        status: 'error',
        error_reason: 'r2',
        version: 2,
      });
      expect((await store.write(errorA(4))).applied).toBe(true);
      expect(await fileData('a.py')).toEqual({
        ...A_FS,
        extract_build: BUILD_1,
        status: 'error',
        version: 3,
      });
      expectNotApplied(await store.write(errorA(5)), {
        reason: 'revision-unchanged',
        revision_id: REV_A,
      });
    });

    // Round two (reviews A, B): each op below keeps the revision and the (absent) reason, so the
    // status alone decides whether it is revision-unchanged.
    it('the status alone decides revision-unchanged too: a reasonless error over a ready FILE is written, a good replace over it is written, a row naming another status is not (INV-26)', async () => {
      await store.write(TREE);
      await store.write(writeA(1));
      // A non-error row naming a status leaves 'ready', which is what is stored.
      const named = codeHalf('a.py', { interface_hash: 'i1', loc: 3, status: 'stale' });
      expectNotApplied(
        await store.write(replace('a.py', 2, REV_A, [...aCode(REV_A), named], A_EDGES)),
        { reason: 'revision-unchanged', revision_id: REV_A },
      );
      expect((await store.write(errorA(3))).applied).toBe(true);
      expect(await fileData('a.py')).toEqual({
        ...A_FS,
        extract_build: BUILD_1,
        status: 'error',
        version: 2,
      });
      expect((await store.write(writeA(4))).applied).toBe(true);
      expect(await fileData('a.py')).toEqual({
        ...A_FS,
        extract_build: BUILD_1,
        interface_hash: 'i1',
        loc: 3,
        status: 'ready',
        version: 3,
      });
    });

    it('any other replace-file leaves status ready and no error_reason, whatever its FILE row names (INV-26, the INV-11 exception)', async () => {
      await store.write(TREE);
      await store.write(errorA(1, 'r1'));
      const row = codeHalf('a.py', {
        interface_hash: 'i1',
        loc: 3,
        status: 'stale',
        error_reason: 'stray',
      });
      expect(
        (await store.write(replace('a.py', 2, REV_A2, [...aCode(REV_A2), row], A_EDGES))).applied,
      ).toBe(true);
      expect(await fileData('a.py')).toEqual({
        ...A_FS,
        extract_build: BUILD_1,
        interface_hash: 'i1',
        loc: 3,
        status: 'ready',
        version: 2,
      });
    });

    // ── L5f (decision 328b; C-STORE INV-26 as amended, spec R5 and R6): FILE.syntax_error ──
    // It follows the last write: a ready replace-file leaves it equal to its FILE row's (removed when
    // the row has none), an error replace-file removes it, and revision-unchanged also needs the
    // stored syntax_error to equal the op's (absent and null both absent; an error op absent).

    const syntaxErrorNow = async (): Promise<unknown> => {
      const data = await fileData('a.py');
      return typeof data === 'object' && data !== null && 'syntax_error' in data
        ? data.syntax_error
        : 'absent';
    };

    it('a ready replace-file sets FILE.syntax_error from its FILE row (L5f)', async () => {
      await store.write(TREE);
      expect((await store.write(writeAWith(1, REV_A, { syntax_error: '2:4 error' }))).applied).toBe(
        true,
      );
      expect(await syntaxErrorNow()).toBe('2:4 error');
    });

    it('a later ready replace-file whose FILE row has none removes FILE.syntax_error (L5f)', async () => {
      await store.write(TREE);
      await store.write(writeAWith(1, REV_A, { syntax_error: '2:4 error' }));
      expect((await store.write(writeAWith(2, REV_A2, {}))).applied).toBe(true);
      expect(await fileData('a.py')).toEqual({
        ...A_FS,
        extract_build: BUILD_1,
        interface_hash: 'i1',
        loc: 3,
        status: 'ready',
        version: 2,
      });
    });

    it('an error replace-file removes FILE.syntax_error, as it removes interface_hash and loc (L5f)', async () => {
      await store.write(TREE);
      await store.write(writeAWith(1, REV_A, { syntax_error: '2:4 error' }));
      expect((await store.write(errorA(2, 'r1'))).applied).toBe(true);
      expect(await fileData('a.py')).toEqual({
        ...A_FS,
        extract_build: BUILD_1,
        status: 'error',
        error_reason: 'r1',
        version: 2,
      });
    });

    it.each([
      [
        'damaged, then damaged elsewhere',
        { syntax_error: '2:4 error' },
        { syntax_error: '3:0 missing' },
        '3:0 missing',
      ],
      ['clean, then damaged', {}, { syntax_error: '2:4 error' }, '2:4 error'],
      ['damaged, then clean', { syntax_error: '2:4 error' }, {}, 'absent'],
    ] as const)(
      'revision-unchanged is not taken when syntax_error differs (%s): the write applies (L5f)',
      async (_name, first, second, after) => {
        await store.write(TREE);
        await store.write(writeAWith(1, REV_A, first));
        expect((await store.write(writeAWith(2, REV_A, second))).applied).toBe(true);
        expect(await syntaxErrorNow()).toBe(after);
      },
    );

    it.each([
      ['both damaged alike', { syntax_error: '2:4 error' }, { syntax_error: '2:4 error' }],
      ['both clean, the op null', {}, { syntax_error: null }],
    ] as const)(
      'revision-unchanged is taken when syntax_error is equal (%s) (L5f)',
      async (_name, first, second) => {
        // A guard: today's revision-unchanged ignores syntax_error, so equal values must keep it.
        await store.write(TREE);
        await store.write(writeAWith(1, REV_A, first));
        expectNotApplied(await store.write(writeAWith(2, REV_A, second)), {
          reason: 'revision-unchanged',
          revision_id: REV_A,
        });
        expect(await syntaxErrorNow()).toBe(
          'syntax_error' in first ? first.syntax_error : 'absent',
        );
      },
    );

    it('an error replace-file over a damaged error FILE at its own revision: syntax_error plays no part, revision-unchanged (L5f)', async () => {
      // An error op counts as absent; the stored error FILE holds none (the error write removed it).
      await store.write(TREE);
      await store.write(writeAWith(1, REV_A, { syntax_error: '2:4 error' }));
      expect((await store.write(errorA(2, 'r1'))).applied).toBe(true);
      expectNotApplied(await store.write(errorA(3, 'r1')), {
        reason: 'revision-unchanged',
        revision_id: REV_A,
      });
    });

    // Loop 13 decision 630: FILE.unextracted follows the last write, as syntax_error does.
    const unextractedNow = async (): Promise<unknown> => {
      const data = await fileData('a.py');
      if (typeof data !== 'object' || data === null || !('unextracted' in data)) return undefined;
      return data.unextracted;
    };

    it.each([
      ['a ready one without a list', () => writeAWith(2, REV_A2, {}), undefined],
      ['an error one', () => errorA(2, 'r1'), undefined],
      ['one with another list', () => writeAWith(2, REV_A2, { unextracted: ['calls'] }), ['calls']],
    ] as const)(
      'FILE.unextracted is what the last replace-file says: %s',
      async (_name, next, want) => {
        await store.write(TREE);
        await store.write(writeAWith(1, REV_A, { unextracted: ['bases', 'calls'] }));
        expect(await unextractedNow()).toEqual(['bases', 'calls']);
        expect((await store.write(next())).applied).toBe(true);
        expect(await unextractedNow()).toEqual(want);
      },
    );

    it('an error replace-file carries its FILE row alone, naming status and a string error_reason: anything else is refused and changes nothing (INV-26)', async () => {
      await seed();
      const before = ordered(await h.readAll());
      const audit = store.auditLog();
      const refused = [
        replace('a.py', 2, REV_A2, [errorRow('a.py', 'x'), moduleRow(A_MOD, 'a.py', REV_A2, 'a')]),
        replace('a.py', 2, REV_A2, [errorRow('a.py', 'x')], [alias(S_F, S_A)]),
        replace('a.py', 2, REV_A2, [
          codeHalf('a.py', { status: 'error', error_reason: 'x', loc: 3 }),
        ]),
        replace('a.py', 2, REV_A2, [codeHalf('a.py', { status: 'error', error_reason: 7 })]),
        // Round two (review B): an identity row is a row too.
        replace('a.py', 2, REV_A2, [errorRow('a.py', 'x'), sym(S_Z, 'variable')]),
      ];
      const codes: string[] = [];
      for (const op of refused) {
        // oxlint-disable-next-line no-await-in-loop -- each refusal on the same graph
        codes.push(await rejection(store.write(op)));
      }
      expect(codes).toEqual(Array.from({ length: 5 }, () => 'WRITE_SHAPE_VIOLATION'));
      expect((await stateOf('a.py'))?.seq).toBe(1);
      expect(ordered(await h.readAll())).toStrictEqual(before);
      expect(store.auditLog()).toEqual(audit);
    });

    // ── controller decision 264 (sprint 89b): C-STORE INV-27, mark-stale; INV-26 as amended ──

    it('mark-stale marks a ready FILE: status stale, the reason, the seq; nothing else changes (INV-27)', async () => {
      await seed();
      const before = ordered(await h.readAll());
      const audit = store.auditLog();
      const aState = await stateOf('a.py');
      const bState = await stateOf('pkg/b.py');
      const receipt = await store.write(mark(5, ['a.py', 'file:pkg/b.py']));
      expect(receipt).toMatchObject({
        applied: true,
        nodesWritten: 1,
        edgesWritten: 0,
        nodesDeleted: 0,
        statementCount: 1,
      });
      expect(receipt.notApplied).toBeUndefined();
      expect(receipt.removedSymbolIds).toBeUndefined();
      // The version stays: no code was written.
      expect(await fileData('a.py')).toEqual({
        ...A_FS,
        extract_build: BUILD_1,
        interface_hash: 'i1',
        loc: 3,
        status: 'stale',
        stale_reason: 'file:pkg/b.py',
        version: 1,
      });
      expect(ordered(await h.readAll())).toStrictEqual(
        withFile(before, 'a.py', { status: 'stale', stale_reason: 'file:pkg/b.py' }),
      );
      expect(await stateOf('a.py')).toEqual({ ...aState, seq: 5 });
      expect(await stateOf('pkg/b.py')).toEqual(bState);
      expect(store.auditLog()).toEqual(audit);
    });

    it('error wins, and a later write wins: mark-stale leaves an error FILE and a FILE at or past its seq as they are (INV-27)', async () => {
      await store.write(TREE);
      await store.write(writeA(1));
      // b.py's CALLS keeps a.py's f SYMBOL through a.py's error replace-file.
      await store.write(writeB(5));
      await store.write(errorA(2, 'runtime-unavailable: no addon'));
      const before = ordered(await h.readAll());
      const aState = await stateOf('a.py');
      const bState = await stateOf('pkg/b.py');
      // a.py's record holds REV_A at seq 2 < 5: only its status keeps it. b.py's seq equals 5.
      const receipt = await store.write(mark(5, ['a.py', 'file:c.py'], ['pkg/b.py', 'file:c.py']));
      expect(receipt).toMatchObject({ applied: true, nodesWritten: 0, statementCount: 1 });
      expect(ordered(await h.readAll())).toStrictEqual(before);
      expect(await fileData('a.py')).toEqual({
        ...A_FS,
        extract_build: BUILD_1,
        status: 'error',
        error_reason: 'runtime-unavailable: no addon',
        version: 2,
      });
      expect(await stateOf('a.py')).toEqual(aState);
      expect(await stateOf('pkg/b.py')).toEqual(bState);
      // One seq further, b.py is marked; a.py still is not.
      expect((await store.write(mark(6, ['a.py', 'r'], ['pkg/b.py', 'r']))).nodesWritten).toBe(1);
      expect(await fileData('a.py')).not.toHaveProperty('stale_reason');
      expect(await fileData('pkg/b.py')).toMatchObject({
        status: 'stale',
        stale_reason: 'r',
      });
    });

    it('a FILE with no code is never marked: one a delete-file emptied, one never code-written, and a path with no FILE (INV-27)', async () => {
      await store.write(TREE);
      await store.write(writeA(1));
      // a.py keeps status 'ready' after the delete-file, but its record holds no revision.
      await store.write(del('a.py', 2));
      const before = ordered(await h.readAll());
      const bState = await stateOf('pkg/b.py');
      const receipt = await store.write(
        mark(5, ['a.py', 'r'], ['pkg/b.py', 'r'], ['pkg/none.py', 'r']),
      );
      expect(receipt).toMatchObject({ applied: true, nodesWritten: 0, statementCount: 1 });
      expect(ordered(await h.readAll())).toStrictEqual(before);
      expect((await stateOf('a.py'))?.seq).toBe(2);
      expect(await stateOf('pkg/b.py')).toEqual(bState);
      expect(await stateOf('pkg/none.py')).toBeUndefined();
    });

    it('a stale FILE is marked again with the new reason; a replace-file at its own revision is then written, never revision-unchanged: ready, no stale_reason (INV-26, INV-27)', async () => {
      await seed();
      await store.write(mark(2, ['a.py', 'file:pkg/b.py']));
      const again = await store.write(mark(3, ['a.py', 'file:c.py, file:pkg/b.py']));
      expect(again).toMatchObject({ applied: true, nodesWritten: 1 });
      expect(await fileData('a.py')).toEqual({
        ...A_FS,
        extract_build: BUILD_1,
        interface_hash: 'i1',
        loc: 3,
        status: 'stale',
        stale_reason: 'file:c.py, file:pkg/b.py',
        version: 1,
      });
      expect((await stateOf('a.py'))?.seq).toBe(3);
      // The revision and the resolve output are what the store holds: only the status differs.
      const receipt = await store.write(writeA(4));
      expect(receipt.applied).toBe(true);
      expect(receipt.notApplied).toBeUndefined();
      expect(await fileData('a.py')).toEqual({
        ...A_FS,
        extract_build: BUILD_1,
        interface_hash: 'i1',
        loc: 3,
        status: 'ready',
        version: 2,
      });
      expect((await store.readFile(wp('a.py'))).nodes.map((n) => n.label).toSorted(order)).toEqual([
        'FILE',
        'METHOD',
        'MODULE',
      ]);
      // Ready again, the same write is revision-unchanged once more.
      expectNotApplied(await store.write(writeA(5)), {
        reason: 'revision-unchanged',
        revision_id: REV_A,
      });
    });

    it('an error replace-file over a stale FILE leaves error and its reason, no stale_reason; a row naming stale_reason is still refused (INV-26)', async () => {
      await seed();
      await store.write(mark(2, ['a.py', 'file:pkg/b.py']));
      const stale = ordered(await h.readAll());
      expect(
        await rejection(
          store.write(
            replace('a.py', 3, REV_A, [
              codeHalf('a.py', { status: 'error', error_reason: 'x', stale_reason: 'y' }),
            ]),
          ),
        ),
      ).toBe('WRITE_SHAPE_VIOLATION');
      expect(ordered(await h.readAll())).toStrictEqual(stale);
      expect((await store.write(errorA(3, 'r1'))).applied).toBe(true);
      expect(await fileData('a.py')).toEqual({
        ...A_FS,
        extract_build: BUILD_1,
        status: 'error',
        error_reason: 'r1',
        version: 2,
      });
      // An error FILE is never marked afterwards (error wins).
      expect((await store.write(mark(4, ['a.py', 'r']))).nodesWritten).toBe(0);
      expect(await fileData('a.py')).not.toHaveProperty('stale_reason');
    });

    it('any good replace-file over a stale FILE leaves ready and no stale_reason, whatever its FILE row names (INV-26, the INV-11 exception)', async () => {
      await seed();
      await store.write(mark(2, ['a.py', 'file:pkg/b.py']));
      const row = codeHalf('a.py', {
        interface_hash: 'i1',
        loc: 3,
        status: 'stale',
        stale_reason: 'stray',
      });
      expect(
        (await store.write(replace('a.py', 3, REV_A2, [...aCode(REV_A2), row], A_EDGES))).applied,
      ).toBe(true);
      expect(await fileData('a.py')).toEqual({
        ...A_FS,
        extract_build: BUILD_1,
        interface_hash: 'i1',
        loc: 3,
        status: 'ready',
        version: 2,
      });
    });

    it('mark-stale refuses a bad op whole and changes nothing: a seq, a root path, a file named twice, an empty or non-string reason (INV-27, INV-20)', async () => {
      await seed();
      const before = ordered(await h.readAll());
      const audit = store.auditLog();
      const forged: unknown[] = [
        { kind: 'mark-stale', seq: -1, files: [{ file: 'a.py', stale_reason: 'r' }] },
        { kind: 'mark-stale', seq: 1.5, files: [{ file: 'a.py', stale_reason: 'r' }] },
        { kind: 'mark-stale', seq: 7, files: [{ file: '.', stale_reason: 'r' }] },
        { kind: 'mark-stale', seq: 7, files: [{ file: '/abs/a.py', stale_reason: 'r' }] },
        {
          kind: 'mark-stale',
          seq: 7,
          files: [
            { file: 'a.py', stale_reason: 'r' },
            { file: 'a.py', stale_reason: 's' },
          ],
        },
        // A good entry beside a bad one: the whole op is refused, a.py unmarked.
        {
          kind: 'mark-stale',
          seq: 7,
          files: [
            { file: 'a.py', stale_reason: 'r' },
            { file: 'pkg/b.py', stale_reason: '' },
          ],
        },
        { kind: 'mark-stale', seq: 7, files: [{ file: 'a.py', stale_reason: 7 }] },
      ];
      const codes: string[] = [];
      for (const op of forged) {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion, no-await-in-loop -- deliberately ill-typed input, each on the same graph
        codes.push(await rejection(store.write(op as WriteOp)));
      }
      expect(codes).toEqual(Array.from({ length: 7 }, () => 'WRITE_SHAPE_VIOLATION'));
      expect(ordered(await h.readAll())).toStrictEqual(before);
      expect((await stateOf('a.py'))?.seq).toBe(1);
      expect(store.auditLog()).toEqual(audit);
      // The control: the good entry alone is applied.
      expect((await store.write(mark(7, ['a.py', 'r']))).nodesWritten).toBe(1);
    });

    // ── BMO-186 (controller decisions 347a, 347b; owner decision 346): C-STORE INV-30 ──
    // A replace-file carries `build`, a non-empty string, else WRITE_SHAPE_VIOLATION (after the
    // stale-seq answer and the no-FILE refusal); every applied replace-file, good or error, sets
    // FILE.extract_build to it; revision-unchanged also needs the stored extract_build to equal it
    // (a FILE with none never does); delete-file and mark-stale leave it. Expected values from that
    // text, by hand.

    /** `op` with its build replaced by `build` (absent when `build` is the ABSENT marker). */
    const ABSENT = Symbol('absent');
    const withBuild = (op: WriteOp, build: unknown): WriteOp => {
      if (op.kind !== 'replace-file') throw new Error('withBuild takes a replace-file');
      const { build: _old, ...rest } = op;
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- deliberately ill-typed input
      return (build === ABSENT ? rest : { ...rest, build }) as WriteOp;
    };
    const buildOf = async (path: string): Promise<unknown> => {
      const data = await fileData(path);
      return typeof data === 'object' && data !== null && 'extract_build' in data
        ? data.extract_build
        : 'absent';
    };
    const BAD_BUILDS: readonly (readonly [string, unknown])[] = [
      ['absent', ABSENT],
      ['empty', ''],
      ['null', null],
      ['a number', 7],
      ['an array', [BUILD_1]],
    ];

    it.each(BAD_BUILDS)(
      'a replace-file whose build is %s is WRITE_SHAPE_VIOLATION: nothing changes, no seq is taken, never revision-unchanged (INV-30)',
      async (_name, bad) => {
        // a.py as writeA(1) left it: the same revision and resolve output, so only the build could
        // make the op revision-unchanged, and an invalid build never does.
        await store.write(TREE);
        await store.write(writeA(1));
        await store.write(writeB(1));
        const before = ordered(await h.readAll());
        const audit = store.auditLog();
        expect(await rejection(store.write(withBuild(writeA(2), bad)))).toBe(
          'WRITE_SHAPE_VIOLATION',
        );
        expect(await rejection(store.write(withBuild(errorA(2, 'r1'), bad)))).toBe(
          'WRITE_SHAPE_VIOLATION',
        );
        expect(ordered(await h.readAll())).toStrictEqual(before);
        expect((await stateOf('a.py'))?.seq).toBe(1);
        expect(store.auditLog()).toEqual(audit);
        // The control: the same op with its build is revision-unchanged at that seq.
        expectNotApplied(await store.write(writeA(2)), {
          reason: 'revision-unchanged',
          revision_id: REV_A,
        });
      },
    );

    it('a FILE with no extract_build and an op with none: still WRITE_SHAPE_VIOLATION, never revision-unchanged (INV-30)', async () => {
      await store.write(TREE);
      await store.write(writeA(1));
      await h.forgetBuild('a.py');
      expect(await buildOf('a.py')).toBe('absent');
      const before = ordered(await h.readAll());
      expect(await rejection(store.write(withBuild(writeA(2), ABSENT)))).toBe(
        'WRITE_SHAPE_VIOLATION',
      );
      expect(ordered(await h.readAll())).toStrictEqual(before);
      expect((await stateOf('a.py'))?.seq).toBe(1);
    });

    it('an invalid build is refused only after the stale-seq answer and the no-FILE refusal (INV-30)', async () => {
      await store.write(TREE);
      await store.write(writeA(5));
      const before = ordered(await h.readAll());
      expectNotApplied(await store.write(withBuild(writeA(3), '')), {
        reason: 'stale-seq',
        current: 5,
      });
      expectNotApplied(await store.write(withBuild(writeA(5), ABSENT)), {
        reason: 'stale-seq',
        current: 5,
      });
      // pkg/c.py has no FILE: refused as before, whatever the build.
      const cRow = codeHalf('pkg/c.py', { interface_hash: 'i3', loc: 1 });
      expect(await rejection(store.write(replace('pkg/c.py', 6, REV_B, [cRow], [], '')))).toBe(
        'WRITE_SHAPE_VIOLATION',
      );
      expect(await stateOf('pkg/c.py')).toBeUndefined();
      expect(ordered(await h.readAll())).toStrictEqual(before);
      expect((await stateOf('a.py'))?.seq).toBe(5);
    });

    it('every applied replace-file sets FILE.extract_build to its build, good or error; another FILE keeps its own (INV-30)', async () => {
      await store.write(TREE);
      expect((await store.write(writeA(1))).applied).toBe(true);
      expect(await buildOf('a.py')).toBe(BUILD_1);
      expect(
        (await store.write(replace('pkg/b.py', 2, REV_B, B_ROWS, B_EDGES, BUILD_2))).applied,
      ).toBe(true);
      expect(await buildOf('pkg/b.py')).toBe(BUILD_2);
      expect(await buildOf('a.py')).toBe(BUILD_1);
      // A new revision at another build.
      expect(
        (await store.write(replace('a.py', 3, REV_A2, aRows(REV_A2), A_EDGES, BUILD_2))).applied,
      ).toBe(true);
      expect(await fileData('a.py')).toEqual({
        ...A_FS,
        extract_build: BUILD_2,
        interface_hash: 'i1',
        loc: 3,
        status: 'ready',
        version: 2,
      });
      // An error replace-file: its build too.
      expect((await store.write(withBuild(errorA(4, 'r1'), BUILD_1))).applied).toBe(true);
      expect(await fileData('a.py')).toEqual({
        ...A_FS,
        extract_build: BUILD_1,
        status: 'error',
        error_reason: 'r1',
        version: 3,
      });
      expect(await buildOf('pkg/b.py')).toBe(BUILD_2);
    });

    it('the build of the op wins over a FILE row naming extract_build; an error row naming it is refused (INV-30, INV-26)', async () => {
      await store.write(TREE);
      const row = codeHalf('a.py', { interface_hash: 'i1', loc: 3, extract_build: 'stray' });
      expect(
        (await store.write(replace('a.py', 1, REV_A, [...aCode(REV_A), row], A_EDGES, BUILD_2)))
          .applied,
      ).toBe(true);
      expect(await buildOf('a.py')).toBe(BUILD_2);
      const before = ordered(await h.readAll());
      const errorRowNamingIt = codeHalf('a.py', {
        status: 'error',
        error_reason: 'r1',
        extract_build: BUILD_1,
      });
      expect(await rejection(store.write(replace('a.py', 2, REV_A, [errorRowNamingIt])))).toBe(
        'WRITE_SHAPE_VIOLATION',
      );
      expect(ordered(await h.readAll())).toStrictEqual(before);
    });

    it('revision-unchanged needs the same build: another build rewrites the file, then its replay is revision-unchanged (INV-30)', async () => {
      await store.write(TREE);
      await store.write(writeA(1));
      await store.write(writeB(1));
      const before = ordered(await h.readAll());
      // Everything but the build is what a.py holds.
      const rewrite = await store.write(withBuild(writeA(2), BUILD_2));
      expect(rewrite.applied).toBe(true);
      expect(rewrite.notApplied).toBeUndefined();
      expect(rewrite.nodesWritten).toBeGreaterThan(0);
      // The same graph, but a.py's FILE: the new build and one more version.
      expect(ordered(await h.readAll())).toStrictEqual(
        withFile(before, 'a.py', { extract_build: BUILD_2, version: 2 }),
      );
      expect(await stateOf('a.py')).toEqual({
        file: 'a.py',
        seq: 2,
        revision_id: REV_A,
        nodeCount: 2,
      });
      expectNotApplied(await store.write(withBuild(writeA(3), BUILD_2)), {
        reason: 'revision-unchanged',
        revision_id: REV_A,
      });
      expect((await stateOf('a.py'))?.seq).toBe(3);
      // Back to the first build: written again.
      expect((await store.write(writeA(4))).applied).toBe(true);
      expect(await buildOf('a.py')).toBe(BUILD_1);
      expect(await fileData('pkg/b.py')).toMatchObject({
        extract_build: BUILD_1,
        version: 1,
      });
    });

    it('an error replace-file at the same reason and another build is written, then its replay is revision-unchanged (INV-30, INV-26)', async () => {
      await store.write(TREE);
      expect((await store.write(errorA(1, 'r1'))).applied).toBe(true);
      expect((await store.write(withBuild(errorA(2, 'r1'), BUILD_2))).applied).toBe(true);
      expect(await fileData('a.py')).toEqual({
        ...A_FS,
        extract_build: BUILD_2,
        status: 'error',
        error_reason: 'r1',
        version: 2,
      });
      expectNotApplied(await store.write(withBuild(errorA(3, 'r1'), BUILD_2)), {
        reason: 'revision-unchanged',
        revision_id: REV_A,
      });
    });

    it('a FILE with no extract_build never matches: the same op is written, and its replay is then revision-unchanged (INV-30)', async () => {
      await store.write(TREE);
      await store.write(writeA(1));
      await store.write(writeB(1));
      await h.forgetBuild('a.py');
      await h.forgetBuild('pkg/b.py');
      expect([await buildOf('a.py'), await buildOf('pkg/b.py')]).toEqual(['absent', 'absent']);
      expect((await store.write(writeA(2))).applied).toBe(true);
      expect(await buildOf('a.py')).toBe(BUILD_1);
      expectNotApplied(await store.write(writeA(3)), {
        reason: 'revision-unchanged',
        revision_id: REV_A,
      });
      // An error FILE with none too.
      expect(
        (await store.write(replace('pkg/b.py', 2, REV_B, [errorRow('pkg/b.py', 'r1')]))).applied,
      ).toBe(true);
      await h.forgetBuild('pkg/b.py');
      expect(
        (await store.write(replace('pkg/b.py', 3, REV_B, [errorRow('pkg/b.py', 'r1')]))).applied,
      ).toBe(true);
      expect(await buildOf('pkg/b.py')).toBe(BUILD_1);
    });

    it('delete-file and mark-stale leave FILE.extract_build as it is (INV-30)', async () => {
      await store.write(TREE);
      await store.write(writeA(1));
      await store.write(replace('pkg/b.py', 1, REV_B, B_ROWS, B_EDGES, BUILD_2));
      expect((await store.write(mark(2, ['pkg/b.py', 'file:a.py']))).nodesWritten).toBe(1);
      expect(await fileData('pkg/b.py')).toMatchObject({
        status: 'stale',
        stale_reason: 'file:a.py',
        extract_build: BUILD_2,
      });
      expect((await store.write(del('a.py', 3))).applied).toBe(true);
      expect(await buildOf('a.py')).toBe(BUILD_1);
      // With no revision held after the delete-file, the same op is written again.
      expect((await store.write(writeA(4))).applied).toBe(true);
      expect(await buildOf('a.py')).toBe(BUILD_1);
    });

    // ── INV-31 (BMO-203): every read is whole, however many rows it answers ──

    it('readFile gives every node and edge of a file of more than 50 of each (INV-31)', async () => {
      await store.write(BIG_TREE);
      expect((await store.write(writeBig(1))).applied).toBe(true);
      const { nodes, edges } = await store.readFile(wp(BIG));
      expect(byKey(nodes)).toEqual(
        byKey([{ label: 'FILE', key: BIG, properties: BIG_FILE_PROPERTIES }, ...BIG_CODE]),
      );
      expect(edgeLines(edges)).toEqual(edgeLines(BIG_EDGES));
    });

    it('nodeKeys lists every key of a label held more than 50 times (INV-31)', async () => {
      await store.write(BIG_TREE);
      await store.write(writeBig(1));
      expect(sorted(await store.nodeKeys('CALL'))).toEqual(sorted(indexes(MANY).map(bigCall)));
      expect(sorted(await store.nodeKeys('SYMBOL'))).toEqual(sorted(indexes(SOME).map(bigSym)));
    });

    it('readAll gives every node and edge of a graph whose replies pass 50 rows (INV-31, decision 198a)', async () => {
      await store.write(BIG_TREE);
      await store.write(writeBig(1));
      expect(ordered(await h.readAll())).toStrictEqual(
        ordered({
          seq: -1,
          nodes: [
            gnode(dirId('.'), 'DIRECTORY', dirRow('.').properties),
            gnode(fileId(BIG), 'FILE', BIG_FILE_PROPERTIES),
            ...BIG_CODE.map(rowNode),
            ...BIG_SYMBOLS.map(rowNode),
          ],
          edges: [
            gedge('HAS_ENTRY', dirId('.'), fileId(BIG)),
            // MODULE, CALL and SYMBOL ids are their keys; a FILE's is makeNodeId's.
            ...BIG_EDGES.map((x) =>
              gedge(x.type, x.fromKey, x.toLabel === 'FILE' ? fileId(x.toKey) : x.toKey),
            ),
          ],
        }),
      );
    });

    it('fileStates, staleNodes and the removal audit each list more than 50 files (INV-31, INV-8, decision 291)', async () => {
      await store.write(SOME_TREE(REV_B));
      expect(await store.fileStates()).toEqual(
        indexes(SOME).map((i) => ({
          file: someFile(i),
          seq: -1,
          revision_id: REV_B,
          nodeCount: 0,
        })),
      );
      for (const i of indexes(SOME)) {
        // Sequential: each write is checked before the next.
        // oxlint-disable-next-line no-await-in-loop
        expect((await store.write(writeSome(i, 1))).applied).toBe(true);
      }
      expect(sorted(await store.nodeKeys('MODULE'))).toEqual(sorted(indexes(SOME).map(someMod)));
      // The disk moves on before the code tier does: every MODULE is stale.
      await store.write(SOME_TREE(REV_B2));
      expect((await store.staleNodes()).toSorted((x, y) => order(x.id, y.id))).toEqual(
        indexes(SOME)
          .map((i) => ({
            id: someMod(i),
            file: someFile(i),
            node_revision: REV_B,
            file_revision: REV_B2,
          }))
          .toSorted((x, y) => order(x.id, y.id)),
      );
      // Each removal takes a FILE alone (decision 291): one audit entry per path, in order.
      const audited = store.auditLog().length;
      const receipt = await store.write(
        mergeFs({ removals: indexes(SOME).map((i) => wp(someFile(i))) }),
      );
      expect(receipt).toMatchObject({ applied: true, nodesDeleted: SOME });
      expect(
        store
          .auditLog()
          .slice(audited)
          .map((a) => [a.scope, a.nodesDeleted, a.calledBy]),
      ).toEqual(indexes(SOME).map((i) => fileAudit(someFile(i), 1)));
      // Their code stays with no FILE: fileStates lists each path seq -1, revision '' (decision 291).
      expect(await store.fileStates()).toEqual(
        indexes(SOME).map((i) => ({ file: someFile(i), seq: -1, revision_id: '', nodeCount: 1 })),
      );
      // Round two (reviews A7, B-F1): 60 sequential writes on a server; the alias sweep case's budget.
    }, 60_000);
  });
}
