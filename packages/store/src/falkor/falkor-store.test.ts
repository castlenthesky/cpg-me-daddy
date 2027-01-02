// FalkorStore over a fake FalkorGraphClient and a fake WritePlanner: no socket, no planner, no
// bootstrap. toStoreError (timeout.ts), readSchemaVersion (bootstrap.ts) and createCypherPlanner
// (cypher.ts) are other modules' work and are mocked, so this file tests only the store's own
// orchestration. Expected values come from C-STORE (05-contracts.yaml) and the brief, with MemoryStore
// (packages/sink/src/file-writes.ts) as the reference for the not-applied receipts.

import type { NodeLabel, WorkspacePath } from '@cpg/model';
import { EDGE_TYPES, isWorkspacePath, makeNodeId, NODE_LABELS, nodeSpec } from '@cpg/model';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AuditEntry,
  CypherStatement,
  DeleteScope,
  EdgeRow,
  NodeRow,
  WriteOp,
  WritePlan,
  WritePlanner,
} from '../contract';
import { storeErrorCode } from '../error';
import { readSchemaVersion } from './bootstrap';
import { createCypherPlanner, planFileOutcome } from './cypher';
import { createFalkorStore } from './falkor-store';
import { META_STATS, readReplyCap } from './reply-cap';
import { toStoreError } from './timeout';
import type {
  FalkorGraphClient,
  FalkorStore,
  FalkorStoreOptions,
  QueryOptions,
  Timed,
} from './types';

vi.mock('./timeout', () => ({
  toStoreError: vi.fn<(error: unknown, context: string) => Error>((error, context) =>
    Object.assign(new Error(`${context}: ${String(error)}`), {
      name: 'StoreError',
      code: 'TIMEOUT',
      cause: error,
    }),
  ),
}));
vi.mock('./bootstrap', () => ({
  readSchemaVersion: vi.fn<() => Promise<number | undefined>>(async () => 3),
}));
vi.mock('./cypher', () => ({
  createCypherPlanner: vi.fn<() => WritePlanner>(() => fakePlanner(() => plan([]))),
  // Decision 200: the outcome statement alone, for an op the planner refuses (cypher.ts's own
  // tests and the cpg-test suites check what it says; here only that the store sends it).
  planFileOutcome: vi.fn<(op: WriteOp, timeoutMs: number) => CypherStatement>((_op, timeoutMs) => ({
    cypher: 'OUTCOME',
    params: { probe: true },
    timeoutMs,
    readOnly: false,
  })),
  // The real constants (the planner's names for the code tier's record on FILE).
  DEFAULT_MAX_ROWS_PER_STATEMENT: 400_000,
  // BMO-203 (INV-31): the planner's default chunk of merge-filesystem rows.
  DEFAULT_FILESYSTEM_CHUNK_ROWS: 5000,
  FILE_CODE_SEQ: 'code_seq',
  FILE_CODE_REVISION: 'code_revision_id',
  WHOLE_GRAPH_CONFIRM: 'I_AM_DROPPING_THE_ENTIRE_GRAPH',
}));

function wp(s: string): WorkspacePath {
  if (!isWorkspacePath(s)) throw new Error(`not a WorkspacePath: ${s}`);
  return s;
}

const FILE = wp('src/a.py');
const ALL_LABELS: readonly NodeLabel[] = NODE_LABELS.map((spec) => spec.label);

interface Call {
  readonly method: 'query' | 'roQuery';
  readonly cypher: string;
  readonly params: Readonly<Record<string, unknown>> | undefined;
  readonly opts: QueryOptions | undefined;
}

type Reply = Partial<Timed<Record<string, unknown>>>;
type Responder = (call: Call) => Reply;

function timed<T>(reply: Reply): Timed<T> {
  return {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a fake reply: rows are whatever the test says
    data: (reply.data ?? []) as T[],
    wallMs: 0,
    serverMs: 0,
    meta: reply.meta ?? [],
    columns: reply.columns ?? [],
  };
}

/**
 * The one row a replace-file's or delete-file's statement answers when it wrote (controller
 * decision 200): the outcome, the code seq it read on the FILE, and written 1.
 */
const APPLIED = { outcome: 'applied', storedSeq: 3, written: 1 } as const;
/** The one row of a statement that wrote nothing: `outcome`, the stored seq it read, written 0. */
const notWritten = (outcome: string, storedSeq: unknown): Record<string, unknown> => ({
  outcome,
  storedSeq,
  written: 0,
});

/** GRAPH.CONFIG GET RESULTSET_SIZE's reply (v4.20.4's shape) for a cap of `n`; -1 is none. */
const capReply = (n: number): unknown => ['RESULTSET_SIZE', n];
const NO_CAP = capReply(-1);
/** A whole-set read's reply (INV-31): one row per UNION ALL branch, its rows as one list. */
const collected = (...branches: readonly (readonly unknown[])[]): Reply => ({
  data: branches.map((rows) => ({ rows: [...rows] })),
});
const isEdgeRead = (call: Call): boolean => call.cypher.includes('->');

/**
 * A client that answers queries with `responder` and GRAPH.CONFIG GET with `cap` (an Error: the
 * command fails with it). `calls` holds the queries; `rawCalls` the raw commands; `order` every call
 * in order ('raw', or the method and the Cypher). `answerCap` changes the cap's reply from then on.
 */
function fakeClient(responder: Responder = () => ({}), cap: unknown = NO_CAP) {
  const calls: Call[] = [];
  const events: string[] = [];
  const rawCalls: (readonly string[])[] = [];
  const order: string[] = [];
  let capAnswer = cap;
  const client: FalkorGraphClient = {
    graphName: 'cpg',
    async query(cypher, params, opts) {
      const call: Call = { method: 'query', cypher, params, opts };
      calls.push(call);
      order.push(`query ${cypher}`);
      const reply = responder(call);
      // A write the test leaves unanswered applied: its one row says so (decision 200).
      return timed(reply.data === undefined ? { ...reply, data: [APPLIED] } : reply);
    },
    async roQuery(cypher, params, opts) {
      const call: Call = { method: 'roQuery', cypher, params, opts };
      calls.push(call);
      order.push(`roQuery ${cypher}`);
      return timed(responder(call));
    },
    async raw<T>(args: readonly string[]): Promise<T> {
      rawCalls.push([...args]);
      order.push('raw');
      if (capAnswer instanceof Error) throw capAnswer;
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a fake reply: whatever the test says
      return capAnswer as T;
    },
    listGraphs: async () => [],
    dropGraph: async () => {},
    close: async () => {
      events.push('client.close');
    },
  };
  const answerCap = (next: unknown): void => {
    capAnswer = next;
  };
  return { client, calls, events, rawCalls, order, answerCap };
}

function statement(cypher: string, readOnly = false): CypherStatement {
  return { cypher, params: { file: 'src/a.py', rows: [1] }, timeoutMs: 777, readOnly };
}

function plan(statements: readonly CypherStatement[], destructive?: DeleteScope): WritePlan {
  return { statements, destructive };
}

function fakePlanner(planFor: (op: WriteOp) => WritePlan, allowedLabels = ALL_LABELS) {
  const planned: WriteOp[] = [];
  const planner: WritePlanner = {
    plan(op) {
      planned.push(op);
      return planFor(op);
    },
    planOverlay: () => {
      throw new Error('planOverlay not expected');
    },
    planScopeDelete: () => {
      throw new Error('planScopeDelete not expected');
    },
    allowedLabels,
    allowedEdgeTypes: [],
  };
  return Object.assign(planner, { planned });
}

// C-STORE INV-30 (BMO-186): the extraction build every replace-file op carries, a non-empty string.
const BUILD = 'build-1';

function replaceFile(
  seq: number,
  revision = 'r2',
  nodes: readonly NodeRow[] = [],
  edges: readonly EdgeRow[] = [],
): WriteOp {
  return {
    kind: 'replace-file',
    file: FILE,
    seq,
    revision_id: revision,
    build: BUILD,
    nodes,
    edges,
  };
}

async function openStore(
  responder: Responder,
  planFor: (op: WriteOp) => WritePlan = () => plan([statement('WRITE')]),
  extra: Partial<FalkorStoreOptions> = {},
  cap: unknown = NO_CAP,
) {
  const fake = fakeClient(responder, cap);
  const planner = fakePlanner(planFor);
  let clock = 100;
  const store = createFalkorStore({
    client: fake.client,
    planner,
    now: () => {
      clock += 5;
      return clock;
    },
    ...extra,
  });
  await store.open();
  return { store, planner, ...fake };
}

/** What `p` rejected with, as [StoreError code, message]; fails the test when it resolves. */
async function rejectionOf(p: Promise<unknown>): Promise<[string | undefined, string]> {
  const error = await p.then(
    () => {
      throw new Error('expected a rejection');
    },
    (e: unknown) => e,
  );
  return [storeErrorCode(error), error instanceof Error ? error.message : String(error)];
}

const pad5 = (i: number): string => String(i).padStart(5, '0');

/** `n` rows `{ i }`. */
const numbered = (n: number): Record<string, unknown>[] =>
  Array.from({ length: n }, (_, i) => ({ i }));
/** `n` rows made by `row`. */
const manyRows = (
  n: number,
  row: (i: number) => Record<string, unknown>,
): Record<string, unknown>[] => Array.from({ length: n }, (_, i) => row(i));
/** A store opened on `responder` under a reply cap of 50. */
const at50 = (responder: Responder): ReturnType<typeof openStore> =>
  openStore(responder, undefined, {}, capReply(50));
/** A removal statement binding `paths`, as the planner's entries scope does. */
const removal = (cypher: string, paths: readonly string[]): CypherStatement => ({
  cypher,
  params: { paths: [...paths] },
  timeoutMs: 777,
  readOnly: false,
});
/** A row filter keeping rows whose labels do not include `label`. */
const labelled =
  (label: string) =>
  (row: Record<string, unknown>): boolean =>
    !(Array.isArray(row['labels']) && row['labels'].includes(label));

beforeEach(() => {
  vi.clearAllMocks();
});

describe('createFalkorStore: capabilities and lifecycle', () => {
  it('reports tier falkordb, dialect cypher and the C-STORE defaults', () => {
    const store = createFalkorStore({
      client: fakeClient().client,
      planner: fakePlanner(() => plan([])),
    });
    expect(store.capabilities).toEqual({
      tier: 'falkordb',
      dialect: 'cypher',
      allowDropGraph: false,
      softLimitNodes: 500_000,
      maxRowsPerStatement: 400_000,
    });
    expect(store.graphName).toBe('cpg');
  });

  it('carries allowDropGraph and softLimitNodes from its options', () => {
    const store = createFalkorStore({
      client: fakeClient().client,
      planner: fakePlanner(() => plan([])),
      allowDropGraph: true,
      softLimitNodes: 10,
      maxRowsPerStatement: 40,
    });
    expect(store.capabilities.allowDropGraph).toBe(true);
    expect(store.capabilities.softLimitNodes).toBe(10);
    expect(store.capabilities.maxRowsPerStatement).toBe(40);
  });

  // BMO-203 (INV-31): the default planner is built at open(), from the cap read there, so a
  // merge-filesystem removal statement (one row per removal path) never answers past the cap.
  it.each([
    ['no cap', -1, 5000],
    ['a cap above the default chunk', 10_000, 5000],
    ['a cap of the default chunk', 5000, 5000],
    ['a cap below it', 4999, 4999],
    ['a cap of 50', 50, 50],
    ['a cap of 2, the smallest cpg reads under', 2, 2],
  ])(
    'defaults the planner at open() to createCypherPlanner({ timeoutMs, maxRowsPerStatement, filesystemChunkRows: min(5000, cap) }): %s',
    async (_what, cap, chunk) => {
      const store = createFalkorStore({
        client: fakeClient(() => ({}), capReply(cap)).client,
        queryTimeoutMs: 1234,
        maxRowsPerStatement: 40,
      });
      expect(vi.mocked(createCypherPlanner)).not.toHaveBeenCalled();
      await store.open();
      expect(vi.mocked(createCypherPlanner)).toHaveBeenCalledTimes(1);
      expect(vi.mocked(createCypherPlanner)).toHaveBeenCalledWith({
        timeoutMs: 1234,
        maxRowsPerStatement: 40,
        filesystemChunkRows: chunk,
      });
    },
  );

  it('the default planner takes queryTimeoutMs 30000 and maxRowsPerStatement 400000 by default', async () => {
    await createFalkorStore({ client: fakeClient().client }).open();
    expect(vi.mocked(createCypherPlanner)).toHaveBeenCalledWith({
      timeoutMs: 30_000,
      maxRowsPerStatement: 400_000,
      filesystemChunkRows: 5000,
    });
  });

  it('an injected planner is used as given: no default planner is built', async () => {
    await createFalkorStore({
      client: fakeClient(() => ({}), capReply(50)).client,
      planner: fakePlanner(() => plan([])),
    }).open();
    expect(vi.mocked(createCypherPlanner)).not.toHaveBeenCalled();
  });

  it('refuses every write and read before open() with STORE_NOT_OPEN, sending nothing', async () => {
    const fake = fakeClient();
    const store = createFalkorStore({ client: fake.client, planner: fakePlanner(() => plan([])) });
    const attempts: (() => Promise<unknown>)[] = [
      () => store.write(replaceFile(1)),
      () => store.fileStates(),
      () => store.nodeKeys('SYMBOL'),
      () => store.stats(),
      () => store.readFile(FILE),
      () => store.staleNodes(),
      () => store.read('RETURN 1'),
      () => store.schemaVersion(),
    ];
    for (const attempt of attempts) {
      const error = await attempt().catch((e: unknown) => e);
      expect(storeErrorCode(error)).toBe('STORE_NOT_OPEN');
    }
    expect(fake.calls).toEqual([]);
    // Round two (review B3): not even the cap is read (INV-31's read happens after the open check).
    expect(fake.rawCalls).toEqual([]);
  });

  it('read() after close(): STORE_NOT_OPEN, and neither the cap nor the query is sent', async () => {
    const fake = fakeClient(() => ({ data: numbered(1) }), capReply(50));
    const store = createFalkorStore({ client: fake.client, planner: fakePlanner(() => plan([])) });
    await store.open();
    await store.close();
    expect((await rejectionOf(store.read('RETURN 1')))[0]).toBe('STORE_NOT_OPEN');
    expect(fake.rawCalls).toEqual([['GRAPH.CONFIG', 'GET', 'RESULTSET_SIZE']]);
    expect(fake.calls).toEqual([]);
  });

  it('close() closes the client, then onClose, once; the store is then not open', async () => {
    const fake = fakeClient();
    const store = createFalkorStore({
      client: fake.client,
      planner: fakePlanner(() => plan([])),
      onClose: async () => {
        fake.events.push('onClose');
      },
    });
    await store.open();
    await store.close();
    await store.close();
    expect(fake.events).toEqual(['client.close', 'onClose']);
    expect(storeErrorCode(await store.stats().catch((e: unknown) => e))).toBe('STORE_NOT_OPEN');
  });

  it('overlayWriter is a SEAT until U10', () => {
    const store = createFalkorStore({
      client: fakeClient().client,
      planner: fakePlanner(() => plan([])),
    });
    expect(() => store.overlayWriter('communities')).toThrow(/not yet implemented \(U10\)/);
  });

  it('auditLog() returns a copy', async () => {
    const { store } = await openStore(() => ({}));
    expect(store.auditLog()).not.toBe(store.auditLog());
  });
});

const deleteFile = (seq: number): WriteOp => ({ kind: 'delete-file', file: FILE, seq });

describe('write: replace-file and delete-file', () => {
  it('executes the ONE planned statement once, through query(), with its own timeout, and nothing else (decision 200)', async () => {
    const { store, calls, planner } = await openStore(() => ({}));
    const op = replaceFile(1);
    await store.write(op);
    expect(planner.planned).toEqual([op]);
    expect(calls).toEqual([
      {
        method: 'query',
        cypher: 'WRITE',
        params: { file: 'src/a.py', rows: [1] },
        opts: { timeoutMs: 777 },
      },
    ]);
    expect(vi.mocked(planFileOutcome)).not.toHaveBeenCalled();
  });

  it('takes the receipt counts from the reply metadata, never from the op', async () => {
    const nodes: NodeRow[] = Array.from({ length: 5 }, (_, i) => ({
      label: 'METHOD',
      key: `file:src/a.py:m${i}`,
      properties: {},
    }));
    const { store } = await openStore(() => ({
      meta: [
        'Labels added: 4',
        'Nodes created: 3',
        'Nodes deleted: 2',
        'Relationships created: 7',
        'Properties set: 40',
        'Query internal execution time: 1.5 milliseconds',
      ],
    }));
    const receipt = await store.write(replaceFile(1, 'r2', nodes));
    expect(receipt).toEqual({
      applied: true,
      nodesWritten: 3,
      edgesWritten: 7,
      nodesDeleted: 2,
      statementCount: 1,
      durationMs: 5,
    });
  });

  // BMO-158 (controller decision 196.2): the sweep's transient anchor and its ALIAS_OF edges are in
  // the reply's counts; the statement returns them (sweepScaffoldNodes, sweepScaffoldEdges) and the
  // receipt and the audit entry are net of them, so they equal MemoryStore's for the same op.
  it('nets the sweep scaffold out of the reply counts: receipt and audit (decision 196)', async () => {
    const scope: DeleteScope = { kind: 'file', file: FILE };
    const { store } = await openStore(
      () => ({
        data: [
          { ...APPLIED, removedSymbolIds: ['s'], sweepScaffoldNodes: 1, sweepScaffoldEdges: 5 },
        ],
        meta: ['Nodes created: 4', 'Nodes deleted: 6', 'Relationships created: 12'],
      }),
      () => plan([statement('DEL')], scope),
    );
    const receipt = await store.write(deleteFile(1));
    expect(receipt).toEqual({
      applied: true,
      nodesWritten: 3,
      edgesWritten: 7,
      nodesDeleted: 5,
      statementCount: 1,
      durationMs: 10,
      removedSymbolIds: ['s'],
    });
    expect(store.auditLog()).toEqual([
      { at: 110, scope, nodesDeleted: 5, calledBy: 'delete-file' },
    ]);
  });

  // Sprint 80's round two (review 1.2), on the statement's one row (decision 200): values other
  // than 1, each column distinct from the other.
  it('nets the one row scaffold whatever its size (decision 196)', async () => {
    const { store } = await openStore(() => ({
      data: [{ ...APPLIED, sweepScaffoldNodes: 2, sweepScaffoldEdges: 4 }],
      meta: ['Nodes created: 5', 'Nodes deleted: 8', 'Relationships created: 5'],
    }));
    const receipt = await store.write(replaceFile(1));
    expect([receipt.nodesWritten, receipt.edgesWritten, receipt.nodesDeleted]).toEqual([3, 1, 6]);
  });

  // Round two (review 1.1): each column counts on its own; one that is no count nets nothing.
  it.each([
    ['the edges are not', { sweepScaffoldNodes: 2, sweepScaffoldEdges: -1 }, [2, 12, 4]],
    ['the nodes are not', { sweepScaffoldNodes: null, sweepScaffoldEdges: 5 }, [4, 7, 6]],
  ])('nets each scaffold column alone when %s a count (decision 196)', async (_what, row, net) => {
    const { store } = await openStore(() => ({
      data: [{ ...APPLIED, ...row }],
      meta: ['Nodes created: 4', 'Nodes deleted: 6', 'Relationships created: 12'],
    }));
    const receipt = await store.write(replaceFile(1));
    expect([receipt.nodesWritten, receipt.edgesWritten, receipt.nodesDeleted]).toEqual(net);
  });

  it.each([
    ['absent', {}],
    ['null', { sweepScaffoldNodes: null, sweepScaffoldEdges: null }],
    ['a string', { sweepScaffoldNodes: '1', sweepScaffoldEdges: '2' }],
    ['negative', { sweepScaffoldNodes: -1, sweepScaffoldEdges: -2 }],
    ['fractional', { sweepScaffoldNodes: 0.5, sweepScaffoldEdges: 1.5 }],
    ['not finite', { sweepScaffoldNodes: Number.NaN, sweepScaffoldEdges: Infinity }],
  ])('a scaffold column %s nets nothing out (decision 196)', async (_what, row) => {
    const { store } = await openStore(() => ({
      data: [{ ...APPLIED, ...row }],
      meta: ['Nodes created: 4', 'Nodes deleted: 6', 'Relationships created: 12'],
    }));
    const receipt = await store.write(replaceFile(1));
    expect([receipt.nodesWritten, receipt.edgesWritten, receipt.nodesDeleted]).toEqual([4, 12, 6]);
  });

  it('reports 0 for a count the reply does not carry', async () => {
    const { store } = await openStore(() => ({}));
    const receipt = await store.write(replaceFile(1));
    expect([receipt.nodesWritten, receipt.edgesWritten, receipt.nodesDeleted]).toEqual([0, 0, 0]);
  });

  it('names the swept SYMBOLs from the row, sorted by code unit, each once (INV-25)', async () => {
    const { store } = await openStore(() => ({
      data: [{ ...APPLIED, removedSymbolIds: ['b.z', 'B.a', 'b.z', 'a'] }],
    }));
    const receipt = await store.write(replaceFile(1));
    expect(receipt.removedSymbolIds).toEqual(['B.a', 'a', 'b.z']);
  });

  it('leaves removedSymbolIds absent when the sweep removed none', async () => {
    const { store } = await openStore(() => ({ data: [{ ...APPLIED, removedSymbolIds: [] }] }));
    const receipt = await store.write(replaceFile(1));
    expect('removedSymbolIds' in receipt).toBe(false);
  });

  it.each([
    ['a negative seq', -1, 'src/a.py'],
    ['a fractional seq', 1.5, 'src/a.py'],
    ['the root as file', 0, '.'],
    ['a non-workspace path', 0, '/abs/a.py'],
  ])('refuses %s with WRITE_SHAPE_VIOLATION, sending nothing', async (_name, seq, file) => {
    const { store, calls } = await openStore(() => ({}));
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test-only brand forge: the store must refuse it
    const op = { kind: 'delete-file', file: file as WorkspacePath, seq } as const;
    const error = await store.write(op).catch((e: unknown) => e);
    expect(storeErrorCode(error)).toBe('WRITE_SHAPE_VIOLATION');
    expect(calls).toEqual([]);
  });

  it('appends one AuditEntry for a destructive write: scope, server-reported nodesDeleted, op kind', async () => {
    const scope: DeleteScope = { kind: 'file', file: FILE };
    const { store } = await openStore(
      () => ({ meta: ['Nodes deleted: 4'] }),
      () => plan([statement('DEL')], scope),
    );
    await store.write(deleteFile(1));
    expect(store.auditLog()).toEqual([
      { at: 110, scope, nodesDeleted: 4, calledBy: 'delete-file' },
    ]);
  });

  it('appends no AuditEntry for a write that deletes nothing', async () => {
    const { store } = await openStore(() => ({}));
    await store.write(replaceFile(1));
    expect(store.auditLog()).toEqual([]);
  });

  it('maps a failed statement with toStoreError and throws it: never a receipt, no audit (INV-20)', async () => {
    const failure = new Error('Query timed out');
    const { store, calls } = await openStore(
      () => {
        throw failure;
      },
      () => plan([statement('DEL')], { kind: 'file', file: FILE }),
    );
    const error = await store.write(replaceFile(1)).catch((e: unknown) => e);
    expect(vi.mocked(toStoreError)).toHaveBeenCalledWith(failure, 'replace-file src/a.py');
    expect(storeErrorCode(error)).toBe('TIMEOUT');
    expect(store.auditLog()).toEqual([]);
    expect(calls).toHaveLength(1);
  });
});

// Controller decision 200 (sprint 83): the one statement decides the outcome and answers ONE row,
// { outcome, storedSeq, written }; the store sends nothing else. Expected receipts are MemoryStore's
// (packages/sink/src/file-writes.ts) and C-STORE's.
/** The statement answers `row`, with write counts the store must not report. */
const answering =
  (row: Record<string, unknown>): Responder =>
  () => ({
    data: [row],
    meta: ['Nodes created: 3', 'Nodes deleted: 2', 'Relationships created: 4'],
  });

// C-STORE may_not: report applied:true for a write that did not reach the backend, or counts it
// did not compute. A reply the store cannot read as one of the outcomes is BACKEND.
const unusable: readonly (readonly [string, WriteOp, readonly Record<string, unknown>[]])[] = [
  ['no row', replaceFile(5), []],
  ['two rows', replaceFile(5), [APPLIED, APPLIED]],
  ['no outcome', replaceFile(5), [{ storedSeq: 3, written: 1 }]],
  ['an outcome it does not know', replaceFile(5), [{ ...APPLIED, outcome: 'written' }]],
  ['applied, yet nothing written', replaceFile(5), [notWritten('applied', 3)]],
  ['applied, written not the number 1', replaceFile(5), [{ ...APPLIED, written: true }]],
  ['stale-seq without a stored seq', replaceFile(5), [notWritten('stale-seq', null)]],
  ['stale-seq, the stored seq a string', replaceFile(5), [notWritten('stale-seq', '7')]],
  ['stale-seq, yet written', replaceFile(5), [{ ...notWritten('stale-seq', 7), written: 1 }]],
  [
    'revision-unchanged, yet written',
    replaceFile(5),
    [{ ...notWritten('revision-unchanged', 3), written: 1 }],
  ],
  ['no-file, yet written', replaceFile(5), [{ ...notWritten('no-file', null), written: 1 }]],
  ['revision-unchanged for a delete-file', deleteFile(5), [notWritten('revision-unchanged', 3)]],
  ['no-file for a delete-file', deleteFile(5), [notWritten('no-file', null)]],
];
describe('write: the outcome the one statement answers (decision 200)', () => {
  const fileScope: DeleteScope = { kind: 'file', file: FILE };
  const destructive = (): WritePlan => plan([statement('WRITE')], fileScope);
  const fileOps: readonly (readonly [string, WriteOp])[] = [
    ['replace-file', replaceFile(5)],
    ['delete-file', deleteFile(5)],
  ];

  it.each(fileOps)(
    'a %s answered stale-seq: applied:false, current the stored seq; one query, nothing counted, no audit (INV-13)',
    async (_kind, op) => {
      const { store, calls } = await openStore(answering(notWritten('stale-seq', 7)), destructive);
      expect(await store.write(op)).toEqual({
        applied: false,
        notApplied: { reason: 'stale-seq', current: 7 },
        nodesWritten: 0,
        edgesWritten: 0,
        nodesDeleted: 0,
        statementCount: 1,
        durationMs: 5,
      });
      expect(calls.map((call) => [call.method, call.cypher])).toEqual([['query', 'WRITE']]);
      expect(store.auditLog()).toEqual([]);
    },
  );

  it("a replace-file answered revision-unchanged: applied:false with the op's revision_id; nothing counted, no audit (decisions 98, 138, 148)", async () => {
    const { store, calls } = await openStore(
      answering(notWritten('revision-unchanged', 3)),
      destructive,
    );
    expect(await store.write(replaceFile(4, 'r1'))).toEqual({
      applied: false,
      notApplied: { reason: 'revision-unchanged', revision_id: 'r1' },
      nodesWritten: 0,
      edgesWritten: 0,
      nodesDeleted: 0,
      statementCount: 1,
      durationMs: 5,
    });
    expect(calls).toHaveLength(1);
    expect(store.auditLog()).toEqual([]);
  });

  it('a replace-file answered no-file: WRITE_SHAPE_VIOLATION naming the file, never a receipt, no audit', async () => {
    const { store, calls } = await openStore(answering(notWritten('no-file', null)), destructive);
    const error = await store.write(replaceFile(1)).catch((e: unknown) => e);
    expect(storeErrorCode(error)).toBe('WRITE_SHAPE_VIOLATION');
    expect(String(error)).toContain('no FILE node for src/a.py');
    expect(calls).toHaveLength(1);
    expect(store.auditLog()).toEqual([]);
  });

  it.each(fileOps)(
    'a %s answered stale-seq at stored seq 0: current 0, a seq like any other (INV-13)',
    async (_kind, op) => {
      const { store } = await openStore(answering(notWritten('stale-seq', 0)), destructive);
      expect((await store.write(op)).notApplied).toEqual({ reason: 'stale-seq', current: 0 });
    },
  );

  it('a delete-file of a path with no FILE is applied (MemoryStore deletes the owned subgraph)', async () => {
    const { store } = await openStore(answering({ ...APPLIED, storedSeq: null }), destructive);
    expect(await store.write(deleteFile(1))).toMatchObject({ applied: true, nodesDeleted: 2 });
  });

  it.each(unusable)('a reply of %s is BACKEND: no receipt, no audit', async (_what, op, rows) => {
    const { store } = await openStore(
      () => ({ data: rows, meta: ['Nodes deleted: 2'] }),
      destructive,
    );
    expect(storeErrorCode(await store.write(op).catch((e: unknown) => e))).toBe('BACKEND');
    expect(store.auditLog()).toEqual([]);
  });
});

// Decision 200: MemoryStore answers stale-seq, revision-unchanged and no FILE before it validates
// rows. For an op the planner refuses, FalkorStore sends planFileOutcome's one statement instead,
// with queryTimeoutMs, and throws the refusal only when that statement answers applied.
describe('write: an op the planner refuses is answered by the outcome statement (decision 200)', () => {
  const wholeGraph: DeleteScope = {
    kind: 'whole-graph',
    confirm: 'I_AM_DROPPING_THE_ENTIRE_GRAPH',
    reason: 'x',
  };
  const refused: readonly (readonly [string, () => WritePlan, string])[] = [
    [
      'two statements (INV-3)',
      () => plan([statement('A'), statement('B')]),
      'WRITE_SHAPE_VIOLATION',
    ],
    ['no statement (INV-3)', () => plan([]), 'WRITE_SHAPE_VIOLATION'],
    [
      'a whole-graph scope (INV-7)',
      () => plan([statement('W')], wholeGraph),
      'UNSAFE_DELETE_REFUSED',
    ],
    [
      'a planner StoreError',
      () => {
        throw Object.assign(new Error('rows'), { name: 'StoreError', code: 'CAPACITY' });
      },
      'CAPACITY',
    ],
  ];
  const probe: Call = {
    method: 'query',
    cypher: 'OUTCOME',
    params: { probe: true },
    opts: { timeoutMs: 30_000 },
  };

  it.each(refused)(
    '%s, answered applied: the refusal, after the outcome statement alone',
    async (_what, planFor, code) => {
      const { store, calls } = await openStore(
        () => ({ data: [notWritten('applied', 3)] }),
        planFor,
      );
      const op = replaceFile(5);
      expect(storeErrorCode(await store.write(op).catch((e: unknown) => e))).toBe(code);
      expect(calls).toEqual([probe]);
      expect(vi.mocked(planFileOutcome)).toHaveBeenCalledWith(op, 30_000);
      expect(store.auditLog()).toEqual([]);
    },
  );

  it.each(refused)('%s at a stale seq: stale-seq, not the refusal', async (_what, planFor) => {
    const { store, calls } = await openStore(
      () => ({ data: [notWritten('stale-seq', 7)] }),
      planFor,
    );
    expect((await store.write(replaceFile(5))).notApplied).toEqual({
      reason: 'stale-seq',
      current: 7,
    });
    expect(calls).toEqual([probe]);
  });

  it.each(refused)(
    '%s, revision and resolve output unchanged: revision-unchanged, not the refusal',
    async (_what, planFor) => {
      const { store, calls } = await openStore(
        () => ({ data: [notWritten('revision-unchanged', 3)] }),
        planFor,
      );
      expect((await store.write(replaceFile(5, 'r1'))).notApplied).toEqual({
        reason: 'revision-unchanged',
        revision_id: 'r1',
      });
      expect(calls).toEqual([probe]);
    },
  );

  it.each(refused)('%s with no FILE: no FILE, not the refusal', async (_what, planFor) => {
    const { store, calls } = await openStore(
      () => ({ data: [notWritten('no-file', null)] }),
      planFor,
    );
    const error = await store.write(replaceFile(5)).catch((e: unknown) => e);
    expect(storeErrorCode(error)).toBe('WRITE_SHAPE_VIOLATION');
    expect(String(error)).toContain('no FILE node for src/a.py');
    expect(calls).toEqual([probe]);
  });

  it('lets the planner StoreError itself through, unchanged', async () => {
    const refusal = Object.assign(new Error('rows'), { name: 'StoreError', code: 'CAPACITY' });
    const { store } = await openStore(
      () => ({ data: [notWritten('applied', 3)] }),
      () => {
        throw refusal;
      },
    );
    await expect(store.write(replaceFile(1))).rejects.toBe(refusal);
  });

  it('a delete-file the planner refuses, at a stale seq: stale-seq', async () => {
    const { store, calls } = await openStore(
      () => ({ data: [notWritten('stale-seq', 9)] }),
      () => plan([]),
    );
    const op = deleteFile(4);
    expect((await store.write(op)).notApplied).toEqual({ reason: 'stale-seq', current: 9 });
    expect(calls).toEqual([probe]);
    expect(vi.mocked(planFileOutcome)).toHaveBeenCalledWith(op, 30_000);
  });

  it('carries queryTimeoutMs to the outcome statement', async () => {
    const { store, calls } = await openStore(
      () => ({ data: [notWritten('stale-seq', 9)] }),
      () => plan([]),
      { queryTimeoutMs: 4321 },
    );
    const op = replaceFile(4);
    await store.write(op);
    expect(vi.mocked(planFileOutcome)).toHaveBeenCalledWith(op, 4321);
    expect(calls.map((call) => call.opts)).toEqual([{ timeoutMs: 4321 }]);
  });

  it.each(refused)(
    'a delete-file: %s, answered applied: the refusal, after the outcome statement alone',
    async (_what, planFor, code) => {
      const { store, calls } = await openStore(
        () => ({ data: [notWritten('applied', 3)] }),
        planFor,
      );
      const op = deleteFile(5);
      expect(storeErrorCode(await store.write(op).catch((e: unknown) => e))).toBe(code);
      expect(calls).toEqual([probe]);
      expect(vi.mocked(planFileOutcome)).toHaveBeenCalledWith(op, 30_000);
    },
  );

  // The outcome statement's reply is read as the planned statement's is; only applied differs
  // (the refusal, after it: the cases above), so every other unusable reply is BACKEND here too.
  it.each(unusable.filter(([, , rows]) => rows.length !== 1 || rows[0]?.['outcome'] !== 'applied'))(
    'an outcome statement reply of %s is BACKEND, never a receipt or the refusal',
    async (_what, op, rows) => {
      const { store } = await openStore(
        () => ({ data: rows }),
        () => plan([]),
      );
      expect(storeErrorCode(await store.write(op).catch((e: unknown) => e))).toBe('BACKEND');
      expect(store.auditLog()).toEqual([]);
    },
  );

  it('a failing outcome statement is mapped with toStoreError and thrown', async () => {
    const failure = new Error('Connection reset');
    const { store } = await openStore(
      () => {
        throw failure;
      },
      () => plan([]),
    );
    const error = await store.write(replaceFile(5)).catch((e: unknown) => e);
    expect(vi.mocked(toStoreError)).toHaveBeenCalledWith(failure, 'replace-file src/a.py');
    expect(storeErrorCode(error)).toBe('TIMEOUT');
  });
});

/** A row a planned removal statement returns (cypher.ts REMOVED_ROWS). */
const removedRow = (path: string, subtree: boolean, deleted: number) => ({
  removal: 0,
  path,
  subtree,
  deleted,
});
/** The audit log without its timestamps. */
const withoutAt = (store: { auditLog(): readonly AuditEntry[] }): unknown[] =>
  store.auditLog().map(({ at: _at, ...rest }) => rest);

describe('write: merge-filesystem, merge-singleton, whole-graph', () => {
  const mergeFs: WriteOp = {
    kind: 'merge-filesystem',
    directories: [],
    files: [],
    links: [],
    moves: [],
    removals: [],
  };

  it('runs a chunked merge-filesystem in plan order and sums the counts; no seq read', async () => {
    const { store, calls } = await openStore(
      (call) => ({ meta: [`Nodes created: ${call.cypher === 'C1' ? 2 : 3}`] }),
      () => plan([statement('C1'), statement('C2')]),
    );
    const receipt = await store.write(mergeFs);
    expect(calls.map((call) => call.cypher)).toEqual(['C1', 'C2']);
    expect(receipt.nodesWritten).toBe(5);
    expect(receipt.statementCount).toBe(2);
  });

  it('sends a readOnly statement through roQuery (INV-17)', async () => {
    const { store, calls } = await openStore(
      () => ({}),
      () => plan([statement('R', true)]),
    );
    await store.write({ kind: 'merge-singleton', metadata: { schema_version: 1 } });
    expect(calls.map((call) => call.method)).toEqual(['roQuery']);
  });

  it.each<[string, readonly Record<string, unknown>[], string | undefined, boolean]>([
    ['whose createdAt matched no row is not applied', [], 't1', false],
    ['whose createdAt matched is', [{ 'm.write_seq': 2 }], 't1', true],
    ['without createdAt is, though it returns no row', [], undefined, true],
  ])('a merge-singleton %s', async (_which, data, createdAt, isApplied) => {
    const { store } = await openStore(
      () => ({ data }),
      () => plan([statement('S', false)]),
    );
    const receipt = await store.write({
      kind: 'merge-singleton',
      metadata: { unfinished: false },
      ...(createdAt === undefined ? {} : { createdAt }),
    });
    expect(receipt.applied).toBe(isApplied);
    expect(receipt.notApplied).toEqual(isApplied ? undefined : { reason: 'other-graph' });
  });

  it('maps a merge-filesystem failure with the op kind as context', async () => {
    const failure = new Error('boom');
    const { store } = await openStore(() => {
      throw failure;
    });
    await expect(store.write(mergeFs)).rejects.toMatchObject({ code: 'TIMEOUT' });
    expect(vi.mocked(toStoreError)).toHaveBeenCalledWith(failure, 'merge-filesystem');
  });

  const wholeGraph: DeleteScope = {
    kind: 'whole-graph',
    confirm: 'I_AM_DROPPING_THE_ENTIRE_GRAPH',
    reason: 'test',
  };

  it('refuses a whole-graph scope without allowDropGraph, sending nothing (INV-7)', async () => {
    const { store, calls } = await openStore(
      () => ({}),
      () => plan([statement('DROP')], wholeGraph),
    );
    const error = await store.write(mergeFs).catch((e: unknown) => e);
    expect(storeErrorCode(error)).toBe('UNSAFE_DELETE_REFUSED');
    expect(calls).toEqual([]);
    expect(store.auditLog()).toEqual([]);
  });

  it('refuses a whole-graph scope without the literal confirm token even when allowed', async () => {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a forged scope the store must refuse
    const forged = { ...wholeGraph, confirm: 'yes' } as unknown as DeleteScope;
    const { store, calls } = await openStore(
      () => ({}),
      () => plan([statement('DROP')], forged),
      { allowDropGraph: true },
    );
    const error = await store.write(mergeFs).catch((e: unknown) => e);
    expect(storeErrorCode(error)).toBe('UNSAFE_DELETE_REFUSED');
    expect(calls).toEqual([]);
  });

  // Sprint 72 (decision 178): merge-filesystem removals audit one entry per removal path, from the
  // rows the planned statements return, as MemoryStore records them.
  const entries: DeleteScope = { kind: 'entries', paths: [wp('a.py'), wp('lib'), wp('gone.py')] };

  it('entries scope: one AuditEntry per removal row, in row order across statements, none for the scope itself', async () => {
    const { store, calls } = await openStore(
      (call) =>
        call.cypher === 'R1'
          ? {
              data: [removedRow('a.py', false, 1), removedRow('lib', true, 3)],
              meta: ['Nodes deleted: 4'],
            }
          : call.cypher === 'R2'
            ? { data: [removedRow('gone.py', false, 0)], meta: ['Nodes deleted: 0'] }
            : { meta: ['Nodes created: 2'] },
      () => plan([statement('R1'), statement('R2'), statement('ADD')], entries),
    );
    const receipt = await store.write(mergeFs);
    expect(calls.map((call) => call.cypher)).toEqual(['R1', 'R2', 'ADD']);
    expect(receipt).toMatchObject({ applied: true, statementCount: 3, nodesDeleted: 4 });
    expect(withoutAt(store)).toEqual([
      { scope: { kind: 'file', file: 'a.py' }, nodesDeleted: 1, calledBy: 'merge-filesystem' },
      {
        scope: { kind: 'subtree', directory: 'lib' },
        nodesDeleted: 3,
        calledBy: 'merge-filesystem',
      },
      { scope: { kind: 'file', file: 'gone.py' }, nodesDeleted: 0, calledBy: 'merge-filesystem' },
    ]);
    // Stamped by the injected clock (openStore's starts at 100, five a call), not Date.now().
    for (const entry of store.auditLog()) {
      expect(entry.at).toBeGreaterThan(100);
      expect(entry.at).toBeLessThan(200);
    }
  });

  it('entries scope: a later statement that fails keeps the entries of the statements that landed, and throws', async () => {
    const failure = new Error('Failed to create relationship; endpoint was not found.');
    const { store } = await openStore(
      (call) => {
        if (call.cypher === 'ADD') throw failure;
        return { data: [removedRow('lib', true, 2)], meta: ['Nodes deleted: 2'] };
      },
      () => plan([statement('R1'), statement('ADD')], entries),
    );
    const error = await store.write(mergeFs).catch((e: unknown) => e);
    expect(storeErrorCode(error)).toBe('TIMEOUT');
    expect(vi.mocked(toStoreError)).toHaveBeenCalledWith(failure, 'merge-filesystem');
    expect(withoutAt(store)).toEqual([
      {
        scope: { kind: 'subtree', directory: 'lib' },
        nodesDeleted: 2,
        calledBy: 'merge-filesystem',
      },
    ]);
  });

  it('entries scope: a row without a string path, a boolean subtree and a number deleted is no entry', async () => {
    const { store } = await openStore(
      () => ({
        data: [
          {},
          { path: 7, subtree: false, deleted: 1 },
          { path: 'a.py', subtree: 'false', deleted: 1 },
          { path: 'a.py', subtree: false, deleted: '1' },
          { path: 'a.py', deleted: 1 },
          removedRow('b.py', false, 1),
        ],
        meta: ['Nodes deleted: 1'],
      }),
      () => plan([statement('R1')], entries),
    );
    await store.write(mergeFs);
    expect(withoutAt(store)).toEqual([
      { scope: { kind: 'file', file: 'b.py' }, nodesDeleted: 1, calledBy: 'merge-filesystem' },
    ]);
  });

  it('a removal-shaped row under any other scope, or none, adds no per-row entry', async () => {
    const row = { data: [removedRow('a.py', false, 1)], meta: ['Nodes deleted: 1'] };
    const plain = await openStore(
      () => row,
      () => plan([statement('W')]),
    );
    await plain.store.write(mergeFs);
    expect(plain.store.auditLog()).toEqual([]);
    const subtree: DeleteScope = { kind: 'subtree', directory: wp('lib') };
    const scoped = await openStore(
      () => row,
      () => plan([statement('W')], subtree),
    );
    await scoped.store.write(mergeFs);
    expect(withoutAt(scoped.store)).toEqual([
      { scope: subtree, nodesDeleted: 1, calledBy: 'merge-filesystem' },
    ]);
  });

  it('runs a whole-graph scope with allowDropGraph and audits it', async () => {
    const { store } = await openStore(
      () => ({ meta: ['Nodes deleted: 9'] }),
      () => plan([statement('DROP')], wholeGraph),
      { allowDropGraph: true },
    );
    const receipt = await store.write(mergeFs);
    expect(receipt.nodesDeleted).toBe(9);
    expect(store.auditLog()).toEqual([
      { at: 110, scope: wholeGraph, nodesDeleted: 9, calledBy: 'merge-filesystem' },
    ]);
  });
});

describe('reads (every one through roQuery, values only as parameters)', () => {
  it('fileStates: both branches, sorted by file in code-unit order; seq -1 and revision "" when never written', async () => {
    const { store, calls } = await openStore(() =>
      collected(
        [
          { file: 'src/b.py', seq: 4, revision_id: 'rb', nodeCount: 6 },
          { file: 'Z.py', seq: null, revision_id: null, nodeCount: 0 },
        ],
        [
          { file: 'src/a.py', seq: 2, revision_id: 'ra', nodeCount: 3 },
          { file: '/not/workspace', seq: 1, revision_id: 'x', nodeCount: 1 },
        ],
      ),
    );
    expect(await store.fileStates()).toEqual([
      { file: 'Z.py', seq: -1, revision_id: '', nodeCount: 0 },
      { file: 'src/a.py', seq: 2, revision_id: 'ra', nodeCount: 3 },
      { file: 'src/b.py', seq: 4, revision_id: 'rb', nodeCount: 6 },
    ]);
    expect(calls.map((call) => call.method)).toEqual(['roQuery']);
  });

  it('nodeKeys: the label and its declared key property, collected; duplicates kept, non-strings dropped', async () => {
    const { store, calls } = await openStore(() => collected(['a.b', 'a.b', null, 7]));
    expect(await store.nodeKeys('SYMBOL')).toEqual(['a.b', 'a.b']);
    expect(await store.nodeKeys('FILE')).toEqual(['a.b', 'a.b']);
    expect(calls.map((call) => [call.method, call.cypher])).toEqual([
      ['roQuery', 'MATCH (n:SYMBOL) RETURN collect(n.fqn) AS rows'],
      ['roQuery', 'MATCH (n:FILE) RETURN collect(n.path) AS rows'],
    ]);
  });

  it('nodeKeys: META_DATA has no key, so no keys and no query', async () => {
    const { store, calls } = await openStore(() => ({}));
    expect(await store.nodeKeys('META_DATA')).toEqual([]);
    expect(calls).toEqual([]);
  });

  it('nodeKeys: a label outside the planner allowlist is STRUCTURAL_TOKEN_REJECTED (INV-9)', async () => {
    const fake = fakeClient();
    const store = createFalkorStore({
      client: fake.client,
      planner: fakePlanner(() => plan([]), ['FILE']),
    });
    await store.open();
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- an injected token the store must refuse
    for (const label of ['SYMBOL', 'X) DETACH DELETE (n'] as NodeLabel[]) {
      const error = await store.nodeKeys(label).catch((e: unknown) => e);
      expect(storeErrorCode(error)).toBe('STRUCTURAL_TOKEN_REJECTED');
    }
    expect(fake.calls).toEqual([]);
  });

  it.each([
    [500_000, false],
    [500_001, true],
  ])('stats: %i nodes -> beyondMeasuredScale %s (INV-21)', async (nodeCount, beyond) => {
    const { store } = await openStore(() => ({ data: [{ nodeCount, edgeCount: 12 }] }));
    expect(await store.stats()).toEqual({ nodeCount, edgeCount: 12, beyondMeasuredScale: beyond });
  });

  // BMO-203 (INV-31): the count is one row by construction; no row means a cap of 0 answered it.
  it('stats: a reply of other than one row is BACKEND naming stats, never an empty graph', async () => {
    for (const data of [
      [],
      [
        { nodeCount: 1, edgeCount: 0 },
        { nodeCount: 1, edgeCount: 0 },
      ],
    ]) {
      const { store } = await openStore(() => ({ data }));
      // Round two: the message as types.ts now specifies it.
      expect(await rejectionOf(store.stats())).toEqual([
        'BACKEND',
        `stats: expected 1 row; got ${String(data.length)}`,
      ]);
    }
  });

  it('stats: the zero counts of an empty graph', async () => {
    const { store } = await openStore(() => ({ data: [{ nodeCount: 0, edgeCount: 0 }] }));
    expect(await store.stats()).toEqual({ nodeCount: 0, edgeCount: 0, beyondMeasuredScale: false });
  });

  it('readFile: the FILE row and owned nodes keyed by their label, and the edges leaving them', async () => {
    const { store, calls } = await openStore((call) => {
      if (!isEdgeRead(call)) {
        return collected(
          [
            {
              labels: ['FILE'],
              props: { path: 'src/a.py', revision_id: 'r1', code_seq: 4, code_revision_id: 'r1' },
            },
          ],
          [
            { labels: ['CPG', 'METHOD'], props: { id: 'file:src/a.py:m', file: 'src/a.py' } },
            { labels: ['CPG', 'CALL'], props: { id: 'file:src/a.py:c', file: 'src/a.py' } },
            { labels: ['CPG'], props: { id: 'unlabelled' } },
          ],
        );
      }
      return collected(
        [],
        [
          {
            fromLabels: ['CPG', 'METHOD'],
            fromId: 'file:src/a.py:m',
            fromPath: null,
            type: 'DECLARES',
            props: {},
            toLabels: ['CPG', 'CALL'],
            toId: 'file:src/a.py:c',
            toFqn: null,
            toPath: null,
            toName: null,
          },
          {
            fromLabels: ['CPG', 'CALL'],
            fromId: 'file:src/a.py:c',
            fromPath: null,
            type: 'CALLS',
            props: { confidence: 1 },
            toLabels: ['SYMBOL'],
            toId: null,
            toFqn: 'pkg.f',
            toPath: null,
            toName: null,
          },
        ],
      );
    });
    const result = await store.readFile(FILE);
    expect(result.nodes).toEqual([
      {
        label: 'CALL',
        key: 'file:src/a.py:c',
        properties: { file: 'src/a.py' },
      },
      { label: 'FILE', key: 'src/a.py', properties: { path: 'src/a.py', revision_id: 'r1' } },
      {
        label: 'METHOD',
        key: 'file:src/a.py:m',
        properties: { file: 'src/a.py' },
      },
    ]);
    expect(result.edges).toEqual([
      {
        type: 'CALLS',
        fromLabel: 'CALL',
        fromKey: 'file:src/a.py:c',
        toLabel: 'SYMBOL',
        toKey: 'pkg.f',
        properties: { confidence: 1 },
      },
      {
        type: 'DECLARES',
        fromLabel: 'METHOD',
        fromKey: 'file:src/a.py:m',
        toLabel: 'CALL',
        toKey: 'file:src/a.py:c',
        properties: {},
      },
    ]);
    expect(calls.every((call) => call.method === 'roQuery')).toBe(true);
    expect(calls.every((call) => call.params?.['file'] === 'src/a.py')).toBe(true);
    expect(calls.some((call) => call.cypher.includes('src/a.py'))).toBe(false);
  });

  it('staleNodes: ONE roQuery, collected, sorted by id (P-B)', async () => {
    const { store, calls } = await openStore(() =>
      collected([
        { id: 'z', file: 'src/a.py', node_revision: 'r0', file_revision: 'r1' },
        { id: 'a', file: 'src/b.py', node_revision: 'q0', file_revision: 'q1' },
        { id: 'bad', file: null, node_revision: 'x', file_revision: 'y' },
      ]),
    );
    expect(await store.staleNodes()).toEqual([
      { id: 'a', file: 'src/b.py', node_revision: 'q0', file_revision: 'q1' },
      { id: 'z', file: 'src/a.py', node_revision: 'r0', file_revision: 'r1' },
    ]);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.method).toBe('roQuery');
  });

  it('a failed read is mapped with toStoreError', async () => {
    const failure = new Error('Query timed out');
    const { store } = await openStore(() => {
      throw failure;
    });
    await expect(store.staleNodes()).rejects.toMatchObject({ code: 'TIMEOUT' });
    expect(vi.mocked(toStoreError)).toHaveBeenCalledWith(failure, 'staleNodes');
  });

  it('read(): caller Cypher through roQuery with its params and timeout (default queryTimeoutMs)', async () => {
    const { store, calls } = await openStore(() => ({ data: [{ n: 1 }] }), undefined, {
      queryTimeoutMs: 4321,
    });
    expect((await store.read('MATCH (n) RETURN n', { x: 1 }, 99)).data).toEqual([{ n: 1 }]);
    await store.read('RETURN 1');
    expect(calls).toEqual([
      {
        method: 'roQuery',
        cypher: 'MATCH (n) RETURN n',
        params: { x: 1 },
        opts: { timeoutMs: 99 },
      },
      { method: 'roQuery', cypher: 'RETURN 1', params: {}, opts: { timeoutMs: 4321 } },
    ]);
  });

  it('read(): a refused or timed-out query is mapped with context "query"', async () => {
    const failure = new Error('graph.RO_QUERY is to be executed only on read-only queries');
    const { store } = await openStore(() => {
      throw failure;
    });
    await expect(store.read('CREATE (n)')).rejects.toMatchObject({ code: 'TIMEOUT' });
    expect(vi.mocked(toStoreError)).toHaveBeenCalledWith(failure, 'query');
  });

  it('schemaVersion(): readSchemaVersion over the store client; failures mapped', async () => {
    const { store, client } = await openStore(() => ({}));
    expect(await store.schemaVersion()).toBe(3);
    expect(vi.mocked(readSchemaVersion)).toHaveBeenCalledWith(client, 30_000);
    const failure = new Error('down');
    vi.mocked(readSchemaVersion).mockRejectedValueOnce(failure);
    await expect(store.schemaVersion()).rejects.toMatchObject({ code: 'TIMEOUT' });
    expect(vi.mocked(toStoreError)).toHaveBeenCalledWith(failure, 'schema version');
  });
});

describe('readFile: rows it cannot place are skipped', () => {
  it('drops nodes without a schema label, key or property map, and edges of unknown type or endpoint', async () => {
    const { store } = await openStore((call) => {
      if (!isEdgeRead(call)) {
        return collected(
          [{ labels: ['FILE'], props: { path: 'src/a.py' } }],
          [
            { labels: ['METHOD'], props: null },
            { labels: ['METHOD', 'CPG'], props: { file: 'src/a.py' } },
          ],
        );
      }
      const base = {
        fromLabels: ['FILE'],
        fromId: null,
        fromPath: 'src/a.py',
        props: null,
        toLabels: ['SYMBOL'],
        toFqn: 'pkg.f',
      };
      return collected(
        [
          { ...base, type: 'BOGUS' },
          { ...base, type: 'SOURCE_FILE', toFqn: null },
        ],
        [
          { ...base, type: 'SOURCE_FILE', fromPath: null },
          { ...base, type: 'SOURCE_FILE', toLabels: ['CPG'] },
          { ...base, type: 7 },
          { ...base, type: 'DEFINES' },
        ],
      );
    });
    expect(await store.readFile(FILE)).toEqual({
      nodes: [{ label: 'FILE', key: 'src/a.py', properties: { path: 'src/a.py' } }],
      edges: [
        {
          type: 'DEFINES',
          fromLabel: 'FILE',
          fromKey: 'src/a.py',
          toLabel: 'SYMBOL',
          toKey: 'pkg.f',
          properties: {},
        },
      ],
    });
  });

  it('nodes sort by label, then key', async () => {
    const { store } = await openStore((call) =>
      isEdgeRead(call)
        ? collected([], [])
        : collected(
            [],
            [
              { labels: ['CPG', 'METHOD'], props: { id: 'b' } },
              { labels: ['CPG', 'METHOD'], props: { id: 'a' } },
            ],
          ),
    );
    expect((await store.readFile(FILE)).nodes.map((node) => node.key)).toEqual(['a', 'b']);
  });
});

// ── readAll (controller decision 198a; FalkorStore.readAll in types.ts) ──
// A fake graph answers by the reads' parameters: META_STATS is FalkorDB's own counts (one row:
// `labels` per label, the CPG co-label included, `relTypes` per type, nodeCount, relCount); the
// other read without `from`/`to` is the ceiling (one row, `top`: the highest internal id, null when
// empty); a window read has `from` (inclusive) and `to` (exclusive) and is the edge read when its
// Cypher contains `->` (rows: type, props and the endpoints' labels and the key properties the statement
// returns, as readFile's), else the node read (rows: labels, props). A window answers ONE row holding its rows
// as the list `rows` (INV-31, BMO-203). Expected payloads come from the types.ts text and
// MemoryStore's shape, never from a run.
interface FakeNode {
  readonly nid: number;
  readonly labels: readonly string[];
  readonly props: Readonly<Record<string, unknown>>;
}
interface FakeEdge {
  readonly from: number;
  readonly type: string;
  readonly props: Readonly<Record<string, unknown>>;
  readonly to: number;
}
const fnode = (
  nid: number,
  labels: readonly string[],
  props: Record<string, unknown>,
): FakeNode => ({
  nid,
  labels,
  props,
});
const fedge = (
  from: number,
  type: string,
  to: number,
  props: Record<string, unknown> = {},
): FakeEdge => ({
  from,
  type,
  props,
  to,
});
/** One end of an edge as the statement asks for it: a key property it does not return is not in the row. */
const endpoint = (
  { cypher }: Call,
  prefix: 'from' | 'to',
  node: FakeNode | undefined,
): Record<string, unknown> => ({
  [`${prefix}Labels`]: node?.labels ?? [],
  ...Object.fromEntries(
    [...cypher.matchAll(/(\w+): [nm]\.(\w+)/g)]
      .filter(([, column]) => column?.startsWith(prefix))
      .map(([, column, prop]) => [column, node?.props[prop ?? ''] ?? null]),
  ),
});
const windowOf = (call: Call): readonly [number, number] | undefined => {
  const from = call.params?.['from'];
  const to = call.params?.['to'];
  return typeof from === 'number' && typeof to === 'number' ? [from, to] : undefined;
};
const isStats = (call: Call): boolean => call.cypher === META_STATS;
const isCeiling = (call: Call): boolean => windowOf(call) === undefined && !isStats(call);
/** db.meta.stats()'s one row (v4.20.4's shape) for these nodes and edges. */
function statsRow(nodes: readonly FakeNode[], edges: readonly FakeEdge[]): Record<string, unknown> {
  const labels: Record<string, number> = {};
  for (const node of nodes)
    for (const label of node.labels) labels[label] = (labels[label] ?? 0) + 1;
  const relTypes: Record<string, number> = {};
  for (const edge of edges) relTypes[edge.type] = (relTypes[edge.type] ?? 0) + 1;
  return {
    labels,
    relTypes,
    relCount: edges.length,
    nodeCount: nodes.length,
    labelCount: Object.keys(labels).length,
    relTypeCount: Object.keys(relTypes).length,
    propertyKeyCount: 0,
  };
}
function fakeGraph(nodes: readonly FakeNode[], edges: readonly FakeEdge[] = []): Responder {
  const byNid = new Map(nodes.map((node): [number, FakeNode] => [node.nid, node]));
  return (call) => {
    if (isStats(call)) return { data: [statsRow(nodes, edges)] };
    const window = windowOf(call);
    if (window === undefined) {
      return { data: [{ top: nodes.length > 0 ? Math.max(...nodes.map((n) => n.nid)) : null }] };
    }
    const [from, to] = window;
    const inside = (nid: number): boolean => nid >= from && nid < to;
    if (isEdgeRead(call)) {
      return collected(
        edges
          .filter((x) => inside(x.from))
          .map((x) => ({
            ...endpoint(call, 'from', byNid.get(x.from)),
            type: x.type,
            props: { ...x.props },
            ...endpoint(call, 'to', byNid.get(x.to)),
          })),
      );
    }
    return collected(
      nodes
        .filter((n) => inside(n.nid))
        .map((n) => ({ labels: [...n.labels], props: { ...n.props } })),
    );
  };
}
const windows = (calls: readonly Call[], edgesToo: boolean): string[] =>
  calls
    .filter((call) => windowOf(call) !== undefined && isEdgeRead(call) === edgesToo)
    .map((call) => (windowOf(call) ?? []).join('-'));
/** A readAll node window read, and an edge window read. */
const nodeWindow = (call: Call): boolean => windowOf(call) !== undefined && !isEdgeRead(call);
const edgeWindow = (call: Call): boolean => windowOf(call) !== undefined && isEdgeRead(call);
/** Each call as 'stats', 'ceiling', or 'nodes <from>-<to>' / 'edges <from>-<to>'. */
const readKinds = (calls: readonly Call[]): string[] =>
  calls.map((call) => {
    if (isStats(call)) return 'stats';
    if (isCeiling(call)) return 'ceiling';
    return `${isEdgeRead(call) ? 'edges' : 'nodes'} ${(windowOf(call) ?? []).join('-')}`;
  });

/** A node of `label` keyed `key`, its other properties never the key. */
const keyed = (nid: number, label: NodeLabel, key: string): FakeNode => {
  const spec = nodeSpec(label);
  return fnode(nid, [...(spec?.cpgCoLabel === true ? ['CPG'] : []), label], {
    name: `not the key of ${key}`,
    [spec?.key[0] ?? '']: key,
  });
};
const idOf = (label: NodeLabel, key: string): string =>
  label === 'FILE'
    ? makeNodeId({ form: 'file', path: wp(key) })
    : label === 'DIRECTORY'
      ? makeNodeId({ form: 'directory', path: wp(key) })
      : key;

// Issue 114: a PACKAGE is keyed on its purl, which neither edge read returned: readAll refused the graph and
// readFile left the edge out. Every pair of labels the schema lets an edge join, each end on its label's key.
describe('an edge read returns whatever property either end is keyed on (issue 114)', () => {
  const PAIRS = EDGE_TYPES.flatMap((spec) =>
    spec.from.flatMap((from) => spec.to.map((to) => [from, spec.type, to] as const)),
  );
  it.each(PAIRS)('readAll: %s -%s-> %s', async (from, type, to) => {
    const { store } = await openStore(
      fakeGraph([keyed(0, from, 'src/one'), keyed(1, to, 'src/two')], [fedge(0, type, 1)]),
    );
    expect((await store.readAll()).edges).toEqual([
      { source: idOf(from, 'src/one'), target: idOf(to, 'src/two'), type },
    ]);
  });

  // readFile starts at the FILE and its :CPG nodes, so no edge it reads leaves any other label.
  const LEAVING = PAIRS.filter(([from]) => from === 'FILE' || nodeSpec(from)?.cpgCoLabel === true);
  it.each(LEAVING)('readFile: %s -%s-> %s', async (fromLabel, type, toLabel) => {
    const ends = [keyed(0, fromLabel, 'src/one'), keyed(1, toLabel, 'src/two')] as const;
    const { store } = await openStore((call) =>
      isEdgeRead(call)
        ? collected(
            [],
            [{ ...endpoint(call, 'from', ends[0]), type, ...endpoint(call, 'to', ends[1]) }],
          )
        : collected([], []),
    );
    expect((await store.readFile(FILE)).edges).toEqual([
      { type, fromLabel, fromKey: 'src/one', toLabel, toKey: 'src/two', properties: {} },
    ]);
  });
});

describe('readAll: the whole graph, paged by internal id windows (decision 198a)', () => {
  const DIR = fnode(0, ['DIRECTORY'], { path: '.', name: '.', status: 'ready' });
  const FILE_A = fnode(1, ['FILE'], {
    path: 'src/a.py',
    name: 'a.py',
    revision_id: 'r1',
    code_seq: 4,
    code_revision_id: 'r1',
    status: 'ready',
    version: 2,
  });
  const METHOD_F = fnode(2, ['CPG', 'METHOD'], {
    id: 'file:src/a.py:METHOD:f',
    file: 'src/a.py',
    name: 'f',
    revision_id: 'r1',
  });
  const SYM_F = fnode(3, ['SYMBOL'], { fqn: 'pkg.f', language: 'python', kind: 'function' });
  const TAG_SOURCE = fnode(4, ['TAG'], { name: 'source' });
  const META = fnode(5, ['META_DATA'], { schema_version: 3 });
  const CALL_F = fnode(6, ['CPG', 'CALL'], {
    id: 'file:src/a.py:CALL:0',
    file: 'src/a.py',
    callee_name: 'f',
    name: 7,
  });
  const GRAPH_NODES = [DIR, FILE_A, METHOD_F, SYM_F, TAG_SOURCE, META, CALL_F];
  const GRAPH_EDGES = [
    fedge(0, 'HAS_ENTRY', 1),
    fedge(2, 'DEFINES', 3),
    fedge(6, 'CALLS', 3, { status: 'resolved' }),
    fedge(2, 'SOURCE_FILE', 1),
    fedge(3, 'TAGGED_BY', 4),
    fedge(2, 'DECLARES', 6),
  ];
  const GRAPH = fakeGraph(GRAPH_NODES, GRAPH_EDGES);
  const DIR_ID = 'dir:.';
  const FILE_ID = 'file:src/a.py';

  it('maps each node and edge to MemoryStore shape: ids by label, bookkeeping and META_DATA left out', async () => {
    const { store } = await openStore(GRAPH);
    expect(await store.readAll()).toStrictEqual({
      seq: -1,
      nodes: [
        {
          id: DIR_ID,
          type: 'DIRECTORY',
          name: '.',
          data: { path: '.', name: '.', status: 'ready' },
        },
        {
          id: FILE_ID,
          type: 'FILE',
          name: 'a.py',
          data: { path: 'src/a.py', name: 'a.py', revision_id: 'r1', status: 'ready', version: 2 },
        },
        // name 7 is no string: data keeps it, the node has no name
        {
          id: 'file:src/a.py:CALL:0',
          type: 'CALL',
          data: { file: 'src/a.py', callee_name: 'f', name: 7 },
        },
        {
          id: 'file:src/a.py:METHOD:f',
          type: 'METHOD',
          name: 'f',
          data: { file: 'src/a.py', name: 'f', revision_id: 'r1' },
        },
        {
          id: 'pkg.f',
          type: 'SYMBOL',
          data: { fqn: 'pkg.f', language: 'python', kind: 'function' },
        },
        { id: 'source', type: 'TAG', name: 'source', data: { name: 'source' } },
      ],
      edges: [
        { source: DIR_ID, target: FILE_ID, type: 'HAS_ENTRY' },
        {
          source: 'file:src/a.py:CALL:0',
          target: 'pkg.f',
          type: 'CALLS',
          data: { status: 'resolved' },
        },
        { source: 'file:src/a.py:METHOD:f', target: 'file:src/a.py:CALL:0', type: 'DECLARES' },
        { source: 'file:src/a.py:METHOD:f', target: 'pkg.f', type: 'DEFINES' },
        { source: 'file:src/a.py:METHOD:f', target: FILE_ID, type: 'SOURCE_FILE' },
        { source: 'pkg.f', target: 'source', type: 'TAGGED_BY' },
      ],
    });
  });

  it('reads db.meta.stats(), the ceiling, each window [from, to) from 0 through it, nodes and edges, then db.meta.stats(); every read RO with queryTimeoutMs', async () => {
    const { store, calls } = await openStore(GRAPH, undefined, {
      readPageSize: 2,
      queryTimeoutMs: 4321,
    });
    await store.readAll();
    expect(windows(calls, false)).toEqual(['0-2', '2-4', '4-6', '6-8']);
    expect(windows(calls, true)).toEqual(['0-2', '2-4', '4-6', '6-8']);
    expect(calls).toHaveLength(11);
    // FalkorDB's counts first and last (INV-31); the ceiling once, before any window.
    const kinds = readKinds(calls);
    expect(kinds.slice(0, 2)).toEqual(['stats', 'ceiling']);
    expect(kinds.at(-1)).toBe('stats');
    expect(kinds.filter((kind) => kind === 'stats' || kind === 'ceiling')).toHaveLength(3);
    for (const call of calls) {
      expect(call.method).toBe('roQuery');
      expect(call.opts?.timeoutMs).toBe(4321);
    }
  });

  it('a window size of 5000 by default; a page with nothing in it does not end the read', async () => {
    const far = fnode(7004, ['SYMBOL'], { fqn: 'z.far' });
    const near = fnode(0, ['SYMBOL'], { fqn: 'a.near' });
    const gap = await openStore(
      fakeGraph([near, far, fnode(12_000, ['SYMBOL'], { fqn: 'm.mid' })]),
    );
    const payload = await gap.store.readAll();
    expect(payload.nodes.map((n) => n.id)).toEqual(['a.near', 'm.mid', 'z.far']);
    expect(windows(gap.calls, false)).toEqual(['0-5000', '5000-10000', '10000-15000']);
    // Round two (review 9): queryTimeoutMs defaults to 30000 (FalkorStoreOptions).
    for (const call of gap.calls) expect(call.opts?.timeoutMs).toBe(30_000);
  });

  // Round two (review 10): windows start at 0, not at the lowest id held.
  it('windows start at internal id 0 even when the lowest id is far above it', async () => {
    const { store, calls } = await openStore(
      fakeGraph([
        fnode(6000, ['TAG'], { name: 'six' }),
        fnode(12_000, ['TAG'], { name: 'twelve' }),
      ]),
    );
    expect((await store.readAll()).nodes.map((n) => n.id)).toEqual(['six', 'twelve']);
    expect(windows(calls, false)).toEqual(['0-5000', '5000-10000', '10000-15000']);
  });

  it('an empty graph: db.meta.stats(), the ceiling, db.meta.stats(); no window', async () => {
    const { store, calls } = await openStore(fakeGraph([]));
    expect(await store.readAll()).toStrictEqual({ seq: -1, nodes: [], edges: [] });
    expect(readKinds(calls)).toEqual(['stats', 'ceiling', 'stats']);
  });

  // Round two (review A4): no window to read is no exemption from the check.
  it('an empty ceiling while FalkorDB counts a node: BACKEND, never an empty graph', async () => {
    const tag = fnode(0, ['TAG'], { name: 't' });
    const { store } = await openStore((call) =>
      isStats(call) ? { data: [statsRow([tag], [])] } : { data: [{ top: null }] },
    );
    expect(await rejectionOf(store.readAll())).toEqual([
      'BACKEND',
      "FalkorStore.readAll read 0 of FalkorDB's 1 nodes and 0 of its 0 edges " +
        '(db.meta.stats(), unchanged during the read): TAG 0 of 1',
    ]);
  });

  it('an empty ceiling after the graph emptied between the two db.meta.stats(): moved', async () => {
    const tag = fnode(0, ['TAG'], { name: 't' });
    let seen = 0;
    const { store } = await openStore((call) => {
      if (!isStats(call)) return { data: [{ top: null }] };
      seen += 1;
      return { data: [statsRow(seen === 1 ? [tag] : [], [])] };
    });
    expect(await rejectionOf(store.readAll())).toEqual([
      'BACKEND',
      "FalkorStore.readAll: FalkorDB's counts moved during the read (db.meta.stats() before and " +
        'after: 1 -> 0 nodes, 0 -> 0 edges), so a write ran while it read; nothing is returned (read again)',
    ]);
  });

  it('a graph of one node at id 0 reads one window', async () => {
    const { store, calls } = await openStore(
      fakeGraph([fnode(0, ['TAG'], { name: 't' })]),
      undefined,
      {
        readPageSize: 3,
      },
    );
    expect((await store.readAll()).nodes).toStrictEqual([
      { id: 't', type: 'TAG', name: 't', data: { name: 't' } },
    ]);
    expect(windows(calls, false)).toEqual(['0-3']);
  });

  it('order rule: nodes by id then type, edges by source, type, target, in code-unit order, whatever the reply order', async () => {
    const graph = fakeGraph(
      [
        fnode(0, ['TAG'], { name: 'x' }),
        fnode(1, ['SYMBOL'], { fqn: 'x' }),
        fnode(2, ['SYMBOL'], { fqn: 'B' }),
        fnode(3, ['SYMBOL'], { fqn: 'a' }),
      ],
      [
        fedge(3, 'TAGGED_BY', 0),
        fedge(3, 'ALIAS_OF', 2),
        fedge(3, 'ALIAS_OF', 1),
        fedge(2, 'ALIAS_OF', 3),
      ],
    );
    const { store } = await openStore(graph, undefined, { readPageSize: 1 });
    const payload = await store.readAll();
    expect(payload.nodes.map((n) => `${n.type} ${n.id}`)).toEqual([
      'SYMBOL B',
      'SYMBOL a',
      'SYMBOL x',
      'TAG x',
    ]);
    expect(payload.edges.map((x) => `${x.source} ${x.type ?? ''} ${x.target}`)).toEqual([
      'B ALIAS_OF a',
      'a ALIAS_OF B',
      'a ALIAS_OF x',
      'a TAGGED_BY x',
    ]);
  });

  // Round two (review 5, 7): the refusal names the row (its labels and properties), and a key that
  // is not a string is refused whatever the label, never coerced.
  it.each([
    [
      'a node with no schema label',
      fnode(1, ['CPG'], { id: 'file:a.py:X', file: 'a.py' }),
      'file:a.py:X',
    ],
    ['an unlabelled node', fnode(1, [], { id: 'file:a.py:Y' }), 'file:a.py:Y'],
    ['a co-labelled node without its id', fnode(1, ['CPG', 'METHOD'], { file: 'a.py' }), 'METHOD'],
    ['a SYMBOL whose fqn is no string', fnode(1, ['SYMBOL'], { fqn: 3 }), 'SYMBOL'],
    [
      'a FILE whose path is no WorkspacePath',
      fnode(1, ['FILE'], { path: '/abs/a.py' }),
      '/abs/a.py',
    ],
    ['a FILE at the root', fnode(1, ['FILE'], { path: '.' }), 'FILE'],
    [
      'a DIRECTORY whose path is no WorkspacePath',
      fnode(1, ['DIRECTORY'], { path: 'a//b' }),
      'a//b',
    ],
    ['a FILE whose path is a number', fnode(1, ['FILE'], { path: 1 }), 'FILE'],
    ['a TAG whose name is a number', fnode(1, ['TAG'], { name: 1 }), 'TAG'],
  ])('%s is refused with SCHEMA_INVALID naming it, never dropped', async (_what, odd, named) => {
    const { store } = await openStore(fakeGraph([fnode(0, ['TAG'], { name: 't' }), odd]));
    const error = await store.readAll().catch((e: unknown) => e);
    expect(storeErrorCode(error)).toBe('SCHEMA_INVALID');
    expect(String(error)).toContain(named);
  });

  it.each([
    ['of a type outside the schema', fedge(0, 'FROBS', 1), 'FROBS'],
    ['into META_DATA', fedge(0, 'TAGGED_BY', 2), 'TAGGED_BY'],
    ['from a node with no schema label', fedge(3, 'ALIAS_OF', 0), 'ALIAS_OF'],
    // Round two (review 4): a META_DATA source, and a target with no schema label.
    ['from META_DATA', fedge(2, 'TAGGED_BY', 0), 'TAGGED_BY'],
    ['into a node with no schema label', fedge(0, 'ALIAS_OF', 3), 'ALIAS_OF'],
  ])('an edge %s is refused with SCHEMA_INVALID naming its type', async (_what, odd, type) => {
    const graph = fakeGraph(
      [
        fnode(0, ['SYMBOL'], { fqn: 'a' }),
        fnode(1, ['SYMBOL'], { fqn: 'b' }),
        fnode(2, ['META_DATA'], { schema_version: 3 }),
        fnode(3, ['CPG'], { id: 'x' }),
      ],
      [odd],
    );
    // The unlabelled node 3 would be refused on its own: the edge case runs on 0-2 alone.
    const nodes = fakeGraph(
      [
        fnode(0, ['SYMBOL'], { fqn: 'a' }),
        fnode(1, ['SYMBOL'], { fqn: 'b' }),
        fnode(2, ['META_DATA'], { schema_version: 3 }),
      ],
      [],
    );
    const responder: Responder = (call) =>
      call.cypher.includes('->') || windowOf(call) === undefined ? graph(call) : nodes(call);
    const { store } = await openStore(responder);
    const error = await store.readAll().catch((e: unknown) => e);
    expect(storeErrorCode(error)).toBe('SCHEMA_INVALID');
    expect(String(error)).toContain(type);
  });

  it('refuses before open() with STORE_NOT_OPEN, sending nothing', async () => {
    const fake = fakeClient(GRAPH);
    const store = createFalkorStore({ client: fake.client, planner: fakePlanner(() => plan([])) });
    expect(storeErrorCode(await store.readAll().catch((e: unknown) => e))).toBe('STORE_NOT_OPEN');
    expect(fake.calls).toEqual([]);
  });

  // Round two (review 8): the ceiling and the node read too, not only the edge read.
  it.each([
    ['db.meta.stats()', isStats],
    ['the ceiling', isCeiling],
    ['a node window', (call: Call) => windowOf(call) !== undefined && !isEdgeRead(call)],
    ['an edge window', (call: Call) => windowOf(call) !== undefined && isEdgeRead(call)],
  ])('a failed read of %s is mapped with toStoreError, context readAll', async (_which, fails) => {
    const failure = new Error('Query timed out');
    const { store } = await openStore((call) => {
      if (fails(call)) throw failure;
      return GRAPH(call);
    });
    await expect(store.readAll()).rejects.toMatchObject({ code: 'TIMEOUT' });
    expect(vi.mocked(toStoreError)).toHaveBeenCalledWith(failure, 'readAll');
  });

  // Round two (review 11): after close() as before open().
  it('refuses after close() with STORE_NOT_OPEN, sending nothing more', async () => {
    const { store, calls } = await openStore(GRAPH);
    await store.close();
    const sent = calls.length;
    expect(storeErrorCode(await store.readAll().catch((e: unknown) => e))).toBe('STORE_NOT_OPEN');
    expect(calls).toHaveLength(sent);
  });

  // Round two (review 1): the edge order has no target label in it.
  it('edges of one source and type order by target id alone, whatever the targets are labelled', async () => {
    const graph = fakeGraph(
      [
        fnode(0, ['CPG', 'CALL'], { id: 'file:a.py:CALL:0', file: 'a.py' }),
        fnode(1, ['CPG', 'METHOD'], { id: 'z', file: 'a.py' }),
        fnode(2, ['SYMBOL'], { fqn: 'a' }),
      ],
      [fedge(0, 'CALLS', 1), fedge(0, 'CALLS', 2)],
    );
    const { store } = await openStore(graph);
    expect((await store.readAll()).edges.map((x) => x.target)).toEqual(['a', 'z']);
  });

  // Round two (review 2): FILE and DIRECTORY ids are C-MODEL's makeNodeId, escaping included.
  it("FILE and DIRECTORY ids are makeNodeId's, escaped, on nodes and on edge endpoints", async () => {
    const graph = fakeGraph(
      [fnode(0, ['DIRECTORY'], { path: 'C:x' }), fnode(1, ['FILE'], { path: 'C:x/a%b.ts' })],
      [fedge(0, 'HAS_ENTRY', 1)],
    );
    const { store } = await openStore(graph);
    const dirId = makeNodeId({ form: 'directory', path: wp('C:x') });
    const fileId = makeNodeId({ form: 'file', path: wp('C:x/a%b.ts') });
    const payload = await store.readAll();
    expect(payload.nodes.map((n) => n.id)).toEqual([dirId, fileId].toSorted());
    expect(payload.edges).toStrictEqual([{ source: dirId, target: fileId, type: 'HAS_ENTRY' }]);
  });

  // Round two (review 3): only the named bookkeeping goes, and only on its own labels.
  it('keeps an id property on a label not keyed on id, and code_seq on a label other than FILE', async () => {
    const graph = fakeGraph([
      fnode(0, ['TAG'], { name: 't', id: 'keep' }),
      fnode(1, ['FILE'], { path: 'a.py', id: 'keep', code_seq: 2, code_revision_id: 'r' }),
      fnode(2, ['CPG', 'METHOD'], {
        id: 'file:a.py:METHOD:f',
        file: 'a.py',
        code_seq: 1,
        code_revision_id: 'r',
      }),
    ]);
    const { store } = await openStore(graph);
    const byType = new Map((await store.readAll()).nodes.map((n) => [n.type, n.data]));
    expect(byType.get('TAG')).toStrictEqual({ name: 't', id: 'keep' });
    expect(byType.get('FILE')).toStrictEqual({ path: 'a.py', id: 'keep' });
    expect(byType.get('METHOD')).toStrictEqual({
      file: 'a.py',
      code_seq: 1,
      code_revision_id: 'r',
    });
  });

  // Round two (review 6): the schema label wherever it stands among the labels.
  it('the type is the schema label wherever it stands among the labels', async () => {
    const { store } = await openStore(
      fakeGraph([fnode(0, ['METHOD', 'CPG'], { id: 'file:a.py:METHOD:g', file: 'a.py' })]),
    );
    expect((await store.readAll()).nodes).toStrictEqual([
      { id: 'file:a.py:METHOD:g', type: 'METHOD', data: { file: 'a.py' } },
    ]);
  });

  it('every call builds its payload afresh: changing one leaves the next as read', async () => {
    const { store } = await openStore(GRAPH);
    const first = await store.readAll();
    for (const node of first.nodes) Object.assign(node.data ?? {}, { name: 'changed' });
    const second = await store.readAll();
    expect(second.nodes.find((n) => n.type === 'TAG')?.data).toStrictEqual({ name: 'source' });
  });

  // ── BMO-203 (C-STORE INV-31; controller decision 353a Q1, the E1 finding behind C1): what the
  // windows gave is checked against FalkorDB's own counts, read before and after them. GRAPH holds
  // 7 nodes (META_DATA's included, two with the CPG co-label) and 6 edges. ──

  /** GRAPH with the rows `keep` refuses left out of the edge (or node) windows, as a cut reply. */
  const losing =
    (keep: (row: Record<string, unknown>) => boolean, edgesToo: boolean): Responder =>
    (call) => {
      const reply = GRAPH(call);
      if (windowOf(call) === undefined || isEdgeRead(call) !== edgesToo) return reply;
      const rows: unknown = reply.data?.[0]?.['rows'];
      return collected(
        (Array.isArray(rows) ? rows : []).filter(
          (row: unknown) => typeof row === 'object' && row !== null && keep({ ...row }),
        ),
      );
    };

  it('an edge the windows did not give: BACKEND naming FalkorStore.readAll and the type, read and held; never a short graph', async () => {
    const { store } = await openStore(losing((row) => row['type'] !== 'CALLS', true));
    expect(await rejectionOf(store.readAll())).toEqual([
      'BACKEND',
      "FalkorStore.readAll read 7 of FalkorDB's 7 nodes and 5 of its 6 edges " +
        '(db.meta.stats(), unchanged during the read): CALLS 0 of 1',
    ]);
  });

  it('a node the windows did not give: named by its label', async () => {
    const { store } = await openStore(losing(labelled('SYMBOL'), false));
    expect(await rejectionOf(store.readAll())).toEqual([
      'BACKEND',
      "FalkorStore.readAll read 6 of FalkorDB's 7 nodes and 6 of its 6 edges " +
        '(db.meta.stats(), unchanged during the read): SYMBOL 0 of 1',
    ]);
  });

  it('META_DATA is counted though the payload leaves it out', async () => {
    const { store } = await openStore(losing(labelled('META_DATA'), false));
    expect(await rejectionOf(store.readAll())).toEqual([
      'BACKEND',
      "FalkorStore.readAll read 6 of FalkorDB's 7 nodes and 6 of its 6 edges " +
        '(db.meta.stats(), unchanged during the read): META_DATA 0 of 1',
    ]);
  });

  it("FalkorDB's counts moved during the read: BACKEND saying so; db.meta.stats() read twice, no retry (decision 353a Q4)", async () => {
    let seen = 0;
    const { store, calls } = await openStore((call) => {
      const reply = GRAPH(call);
      if (!isStats(call)) return reply;
      seen += 1;
      // A TAG written between the two reads.
      return seen === 1
        ? reply
        : { data: [statsRow([...GRAPH_NODES, fnode(7, ['TAG'], { name: 'late' })], GRAPH_EDGES)] };
    });
    expect(await rejectionOf(store.readAll())).toEqual([
      'BACKEND',
      "FalkorStore.readAll: FalkorDB's counts moved during the read (db.meta.stats() before and " +
        'after: 7 -> 8 nodes, 6 -> 6 edges), so a write ran while it read; nothing is returned (read again)',
    ]);
    expect(calls.filter(isStats)).toHaveLength(2);
    expect(calls.filter(isCeiling)).toHaveLength(1);
  });

  it.each([
    ['before the windows', 1],
    ['after them', 2],
  ])(
    'a db.meta.stats() reply that is no row of counts, %s: BACKEND, nothing returned',
    async (_when, bad) => {
      let seen = 0;
      const { store } = await openStore((call) => {
        if (!isStats(call)) return GRAPH(call);
        seen += 1;
        return seen === bad ? { data: [] } : GRAPH(call);
      });
      expect(await rejectionOf(store.readAll())).toEqual([
        'BACKEND',
        'readAll: db.meta.stats() gave no counts to check the read against ([])',
      ]);
    },
  );

  // Round two (reviews A3, B2): each message pinned (types.ts, reply-cap.ts collectedRows), so a
  // loose unpack that checkReadAll's own message would cover is caught; a window of 2 rows whose
  // lists hold every row is still BACKEND.
  it.each([
    ['no row (a cap of 0 set since open)', []],
    ['two rows', [{ top: 7 }, { top: 7 }]],
  ])('the ceiling answering %s: BACKEND, no window read', async (_what, data) => {
    const { store, calls } = await openStore((call) => (isCeiling(call) ? { data } : GRAPH(call)));
    expect(await rejectionOf(store.readAll())).toEqual([
      'BACKEND',
      `readAll: max(ID(n)) answered ${String(data.length)} rows; expected 1`,
    ]);
    expect(calls.filter((call) => windowOf(call) !== undefined)).toEqual([]);
  });

  it.each([
    ['a node window', nodeWindow, 'no row', () => [], 0],
    [
      'a node window',
      nodeWindow,
      'its list and an empty one',
      (rows: unknown) => [{ rows }, { rows: [] }],
      2,
    ],
    ['a node window', nodeWindow, 'a row whose rows is no list', () => [{ rows: 'x' }], 1],
    ['an edge window', edgeWindow, 'no row', () => [], 0],
    [
      'an edge window',
      edgeWindow,
      'its list and an empty one',
      (rows: unknown) => [{ rows }, { rows: [] }],
      2,
    ],
    ['an edge window', edgeWindow, 'a row whose rows is no list', () => [{ rows: 'x' }], 1],
  ])(
    '%s answering %s: BACKEND naming readAll and the row count, never an empty or short graph',
    async (_which, bad, _what, reply, got) => {
      const { store } = await openStore((call) => {
        const good = GRAPH(call);
        return bad(call) ? { data: reply(good.data?.[0]?.['rows']) } : good;
      });
      expect(await rejectionOf(store.readAll())).toEqual([
        'BACKEND',
        `readAll: expected 1 row(s), each holding its rows as one list; got ${String(got)}`,
      ]);
    },
  );

  it("a window of more rows than the server's cap comes back whole: the cap binds read() alone", async () => {
    const tags = Array.from({ length: 10_001 }, (_, i) =>
      fnode(i, ['TAG'], { name: `t${pad5(i)}` }),
    );
    const { store } = await openStore(
      fakeGraph(tags),
      undefined,
      { readPageSize: 20_000 },
      capReply(50),
    );
    expect((await store.readAll()).nodes).toHaveLength(10_001);
  });
});

// ── BMO-203 (C-STORE INV-31; controller decisions 353, 353a): FalkorDB's reply cap ──
// Expected values from reply-cap.ts's spec and the C2 answers (Q2: CAPACITY naming the cap, the
// row count and how to page; Q4: no retry; Q5: refuse to open, naming GRAPH.CONFIG GET
// RESULTSET_SIZE and why cpg needs it).

describe("open(): reads FalkorDB's reply cap (INV-31, decision 353a Q5)", () => {
  it('reads RESULTSET_SIZE once, through raw(GRAPH.CONFIG GET RESULTSET_SIZE), and sends no query', async () => {
    const { rawCalls, calls } = await openStore(() => ({}), undefined, {}, capReply(50));
    expect(rawCalls).toEqual([['GRAPH.CONFIG', 'GET', 'RESULTSET_SIZE']]);
    expect(calls).toEqual([]);
  });

  // Round two (review A5): readReplyCap classifies a rejected cap read (TIMEOUT and CONNECTION_LOST
  // kept, else BACKEND; reply-cap.test.ts pins it); open() throws its error unchanged, whatever it
  // is. Here toStoreError is mocked, so the expected error is readReplyCap's own on a twin client.
  it.each([
    ['a cap of 0', capReply(0), "FalkorDB's RESULTSET_SIZE is 0"],
    ['a cap of 1', capReply(1), "FalkorDB's RESULTSET_SIZE is 1"],
    ['a refused command', new Error('ERR unknown subcommand'), 'ERR unknown subcommand'],
    ['an unexpected reply', 'OK', 'GRAPH.CONFIG GET RESULTSET_SIZE'],
  ])(
    "%s: open() throws readReplyCap's error unchanged and the store stays closed",
    async (_what, cap, named) => {
      const fake = fakeClient(() => ({}), cap);
      const store = createFalkorStore({ client: fake.client });
      const refusal = await rejectionOf(store.open());
      expect(refusal).toEqual(await rejectionOf(readReplyCap(fakeClient(() => ({}), cap).client)));
      expect(refusal[0]).not.toBe('STORE_NOT_OPEN');
      expect(refusal[1]).toContain(named);
      for (const attempt of [
        () => store.stats(),
        () => store.read('RETURN 1'),
        () => store.readAll(),
      ]) {
        // oxlint-disable-next-line no-await-in-loop
        expect((await rejectionOf(attempt()))[0]).toBe('STORE_NOT_OPEN');
      }
      expect(vi.mocked(createCypherPlanner)).not.toHaveBeenCalled();
      expect(fake.calls).toEqual([]);
      // Round two (review B3): the one cap read open() made, and nothing after it.
      expect(fake.rawCalls).toEqual([['GRAPH.CONFIG', 'GET', 'RESULTSET_SIZE']]);
    },
  );
});

describe('read(): an answer at the reply cap is CAPACITY, never rows (INV-31, decision 353a Q2)', () => {
  it('reads the cap before each query, then sends it; an answer under the cap comes back', async () => {
    const { store, order } = await openStore(
      () => ({ data: numbered(49) }),
      undefined,
      {},
      capReply(50),
    );
    expect((await store.read('UNWIND range(1, 49) AS i RETURN i')).data).toHaveLength(49);
    await store.read('RETURN 1');
    // One at open(), then one before each query.
    expect(order).toEqual([
      'raw',
      'raw',
      'roQuery UNWIND range(1, 49) AS i RETURN i',
      'raw',
      'roQuery RETURN 1',
    ]);
  });

  it.each([[50], [51], [10_000]])(
    '%i rows at a cap of 50: CAPACITY naming the cap, the row count and how to page',
    async (n) => {
      const { store } = await openStore(() => ({ data: numbered(n) }), undefined, {}, capReply(50));
      expect(await rejectionOf(store.read('MATCH (n) RETURN n'))).toEqual([
        'CAPACITY',
        `the answer reached FalkorDB's reply cap: ${String(n)} rows came back and RESULTSET_SIZE is ` +
          '50, so it may be cut (FalkorDB cuts every reply at RESULTSET_SIZE rows without saying ' +
          'so). Page it below 50 rows with ORDER BY and SKIP/LIMIT, or return an aggregate ' +
          '(count(), collect())',
      ]);
    },
  );

  it('the cap read just before the query counts, not the one open() read', async () => {
    const { store, answerCap } = await openStore(() => ({ data: numbered(5) }));
    expect((await store.read('RETURN 1')).data).toHaveLength(5);
    answerCap(capReply(5));
    expect((await rejectionOf(store.read('RETURN 1')))[0]).toBe('CAPACITY');
    answerCap(capReply(6));
    expect((await store.read('RETURN 1')).data).toHaveLength(5);
  });

  it('no cap (-1): any number of rows comes back', async () => {
    const { store } = await openStore(() => ({ data: numbered(20_000) }));
    expect((await store.read('MATCH (n) RETURN n')).data).toHaveLength(20_000);
  });

  // Round two (review A5): as at open(), read() throws readReplyCap's own error unchanged.
  it.each([
    ['refused', new Error('NOPERM this user has no permissions'), 'NOPERM'],
    ['0', capReply(0), "FalkorDB's RESULTSET_SIZE is 0"],
    ['an unexpected reply', 'OK', 'GRAPH.CONFIG GET RESULTSET_SIZE'],
  ])(
    "a cap %s since open(): readReplyCap's error, and the query is never sent",
    async (_what, cap, named) => {
      const { store, answerCap, calls } = await openStore(() => ({ data: numbered(1) }));
      answerCap(cap);
      const refusal = await rejectionOf(store.read('RETURN 1'));
      expect(refusal).toEqual(await rejectionOf(readReplyCap(fakeClient(() => ({}), cap).client)));
      expect(refusal[1]).toContain(named);
      expect(calls).toEqual([]);
    },
  );
});

describe('whole-set reads: one row per branch, holding the rows as one list (INV-31)', () => {
  it('a list longer than the cap comes back whole: fileStates, nodeKeys, staleNodes, readFile', async () => {
    const states = await at50(() =>
      collected(
        manyRows(60, (i) => ({ file: `f${pad5(i)}.py`, seq: 1, revision_id: 'r', nodeCount: 1 })),
        manyRows(60, (i) => ({ file: `g${pad5(i)}.py`, seq: -1, revision_id: '', nodeCount: 1 })),
      ),
    );
    expect(await states.store.fileStates()).toHaveLength(120);
    const keys = await at50(() =>
      collected(manyRows(120, (i) => ({ i })).map((_, i) => `k${pad5(i)}`)),
    );
    expect(await keys.store.nodeKeys('SYMBOL')).toHaveLength(120);
    const stale = await at50(() =>
      collected(
        manyRows(120, (i) => ({
          id: `n${pad5(i)}`,
          file: 'src/a.py',
          node_revision: 'r0',
          file_revision: 'r1',
        })),
      ),
    );
    expect(await stale.store.staleNodes()).toHaveLength(120);
    const file = await at50((call) =>
      isEdgeRead(call)
        ? collected([], [])
        : collected(
            [],
            manyRows(120, (i) => ({
              labels: ['CPG', 'METHOD'],
              props: { id: `file:src/a.py:METHOD:m${pad5(i)}`, file: 'src/a.py' },
            })),
          ),
    );
    expect((await file.store.readFile(FILE)).nodes).toHaveLength(120);
    // Round two (reviews A2, B1): the edge read's list over the cap too.
    const edges = await at50((call) =>
      isEdgeRead(call)
        ? collected(
            [],
            manyRows(120, (i) => ({
              fromLabels: ['CPG', 'METHOD'],
              fromId: `file:src/a.py:METHOD:m${pad5(i)}`,
              fromPath: null,
              type: 'DEFINES',
              props: {},
              toLabels: ['SYMBOL'],
              toFqn: `pkg.m${pad5(i)}`,
            })),
          )
        : collected([], []),
    );
    expect((await edges.store.readFile(FILE)).edges).toHaveLength(120);
  });

  // Round two (reviews A2, B1): readFile's node read answers well, its edge read does not.
  it.each([
    ['no row', []],
    ['three rows', manyRows(3, () => ({ rows: [] }))],
    ['rows that are no lists', manyRows(2, () => ({ rows: 'x' }))],
  ])('readFile: an edge read answering %s is BACKEND naming the read', async (_what, data) => {
    const { store } = await openStore((call) => (isEdgeRead(call) ? { data } : collected([], [])));
    expect(await rejectionOf(store.readFile(FILE))).toEqual([
      'BACKEND',
      `readFile src/a.py: expected 2 row(s), each holding its rows as one list; got ${String(data.length)}`,
    ]);
  });

  const READS: readonly [string, (store: FalkorStore) => Promise<unknown>, string, number][] = [
    ['fileStates', (store) => store.fileStates(), 'fileStates', 2],
    ['nodeKeys', (store) => store.nodeKeys('SYMBOL'), 'nodeKeys SYMBOL', 1],
    ['staleNodes', (store) => store.staleNodes(), 'staleNodes', 1],
    ['readFile', (store) => store.readFile(FILE), 'readFile src/a.py', 2],
  ];
  it.each(READS)(
    '%s: a reply of another row count, or a row with no list, is BACKEND naming the read',
    async (_name, read, named, branches) => {
      const replies: readonly Record<string, unknown>[][] = [
        [],
        manyRows(branches + 1, () => ({ rows: [] })),
        manyRows(branches, () => ({ rows: 'x' })),
      ];
      for (const data of replies) {
        // oxlint-disable-next-line no-await-in-loop
        const { store } = await openStore(() => ({ data }));
        // oxlint-disable-next-line no-await-in-loop
        expect(await rejectionOf(read(store))).toEqual([
          'BACKEND',
          `${named}: expected ${String(branches)} row(s), each holding its rows as one list; got ${String(data.length)}`,
        ]);
      }
    },
  );
});

describe('merge-filesystem removals: one row per removal path, or BACKEND (INV-31, INV-8)', () => {
  const op: WriteOp = {
    kind: 'merge-filesystem',
    directories: [],
    files: [],
    links: [],
    moves: [],
    removals: [wp('a.py'), wp('lib'), wp('gone.py')],
  };
  const scope: DeleteScope = { kind: 'entries', paths: op.removals };
  const ROWS: Record<string, Record<string, unknown>[]> = {
    R1: [removedRow('a.py', false, 1), removedRow('lib', true, 3)],
    R2: [removedRow('gone.py', false, 0)],
  };

  it('a statement answering one row per removal path it binds: audited as before', async () => {
    const { store } = await openStore(
      (call) => ({ data: ROWS[call.cypher] ?? [] }),
      () =>
        plan([removal('R1', ['a.py', 'lib']), removal('R2', ['gone.py']), statement('ADD')], scope),
    );
    expect((await store.write(op)).applied).toBe(true);
    expect(withoutAt(store)).toHaveLength(3);
  });

  it.each([
    ['fewer', ['a.py', 'lib', 'x.py'], 2, 3],
    ['more', ['a.py'], 2, 1],
  ])(
    '%s rows than removal paths: BACKEND naming the op and both counts, after auditing the rows it did answer; nothing after it runs',
    async (_what, paths, rows, bound) => {
      const { store, calls } = await openStore(
        (call) => ({ data: ROWS[call.cypher] ?? [] }),
        () => plan([removal('R1', paths), statement('ADD')], scope),
      );
      // Round two (review B6): the message as types.ts now specifies it.
      expect(await rejectionOf(store.write(op))).toEqual([
        'BACKEND',
        `merge-filesystem: a removal statement answered ${String(rows)} row(s) for ${String(bound)} ` +
          'removal path(s); its removals landed, and the audit (INV-8) holds only the rows it ' +
          "answered (FalkorDB's reply cap may have cut the reply)",
      ]);
      expect(withoutAt(store)).toEqual([
        { scope: { kind: 'file', file: 'a.py' }, nodesDeleted: 1, calledBy: 'merge-filesystem' },
        {
          scope: { kind: 'subtree', directory: 'lib' },
          nodesDeleted: 3,
          calledBy: 'merge-filesystem',
        },
      ]);
      expect(calls.map((call) => call.cypher)).toEqual(['R1']);
    },
  );
});
