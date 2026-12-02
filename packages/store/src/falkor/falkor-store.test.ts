// FalkorStore over a fake FalkorGraphClient and a fake WritePlanner: no socket, no planner, no
// bootstrap. toStoreError (timeout.ts), readSchemaVersion (bootstrap.ts) and createCypherPlanner
// (cypher.ts) are other modules' work and are mocked, so this file tests only the store's own
// orchestration. Expected values come from C-STORE (05-contracts.yaml) and the brief, with MemoryStore
// (packages/sink/src/file-writes.ts) as the reference for the not-applied receipts.

import type { NodeLabel, WorkspacePath } from '@cpg/model';
import { isWorkspacePath, makeNodeId, NODE_LABELS } from '@cpg/model';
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
import { createCypherPlanner } from './cypher';
import { createFalkorStore } from './falkor-store';
import { toStoreError } from './timeout';
import type { FalkorGraphClient, FalkorStoreOptions, QueryOptions, Timed } from './types';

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
  // The real constants (the planner's names for the code tier's record on FILE).
  DEFAULT_MAX_ROWS_PER_STATEMENT: 5000,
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
  };
}

const isFileRecordRead = (call: Call): boolean =>
  call.method === 'roQuery' &&
  call.cypher.startsWith('MATCH (f:FILE {path: $file}) RETURN f.code_seq');

function fakeClient(responder: Responder = () => ({})) {
  const calls: Call[] = [];
  const events: string[] = [];
  const client: FalkorGraphClient = {
    graphName: 'cpg',
    async query(cypher, params, opts) {
      const call: Call = { method: 'query', cypher, params, opts };
      calls.push(call);
      const reply = responder(call);
      // A write the test leaves unanswered applied: a guarded file statement (and SEQ_ADVANCE)
      // returns a row only when it wrote, so the fake answers one row.
      return timed(reply.data === undefined ? { ...reply, data: [{}] } : reply);
    },
    async roQuery(cypher, params, opts) {
      const call: Call = { method: 'roQuery', cypher, params, opts };
      calls.push(call);
      const reply = responder(call);
      // A FILE record read the test leaves unanswered finds the walker's FILE, never code-written.
      if (isFileRecordRead(call) && reply.data === undefined) {
        return timed({ ...reply, data: [{ seq: null, revision_id: null }] });
      }
      return timed(reply);
    },
    raw: async () => {
      throw new Error('raw not expected');
    },
    listGraphs: async () => [],
    dropGraph: async () => {},
    close: async () => {
      events.push('client.close');
    },
  };
  return { client, calls, events };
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

function replaceFile(
  seq: number,
  revision = 'r2',
  nodes: readonly NodeRow[] = [],
  edges: readonly EdgeRow[] = [],
): WriteOp {
  return { kind: 'replace-file', file: FILE, seq, revision_id: revision, nodes, edges };
}

async function openStore(
  responder: Responder,
  planFor: (op: WriteOp) => WritePlan = () => plan([statement('WRITE')]),
  extra: Partial<FalkorStoreOptions> = {},
) {
  const fake = fakeClient(responder);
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
      maxRowsPerStatement: 5000,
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

  it('defaults the planner to createCypherPlanner({ timeoutMs: queryTimeoutMs, maxRowsPerStatement })', () => {
    createFalkorStore({ client: fakeClient().client, queryTimeoutMs: 1234 });
    expect(vi.mocked(createCypherPlanner)).toHaveBeenCalledWith({
      timeoutMs: 1234,
      maxRowsPerStatement: 5000,
    });
    createFalkorStore({ client: fakeClient().client, maxRowsPerStatement: 40 });
    expect(vi.mocked(createCypherPlanner)).toHaveBeenLastCalledWith({
      timeoutMs: 30_000,
      maxRowsPerStatement: 40,
    });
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

describe('write: replace-file and delete-file', () => {
  it('executes the ONE planned statement once, through query(), with its own timeout', async () => {
    const { store, calls, planner } = await openStore(() => ({}));
    const op = replaceFile(1);
    await store.write(op);
    expect(planner.planned).toEqual([op]);
    const writes = calls.filter((call) => !isFileRecordRead(call));
    expect(writes).toEqual([
      {
        method: 'query',
        cypher: 'WRITE',
        params: { file: 'src/a.py', rows: [1] },
        opts: { timeoutMs: 777 },
      },
    ]);
  });

  it('takes the receipt counts from the reply metadata, never from the op', async () => {
    const nodes: NodeRow[] = Array.from({ length: 5 }, (_, i) => ({
      label: 'METHOD',
      key: `file:src/a.py:m${i}`,
      properties: {},
    }));
    const { store } = await openStore((call) =>
      isFileRecordRead(call)
        ? {}
        : {
            meta: [
              'Labels added: 4',
              'Nodes created: 3',
              'Nodes deleted: 2',
              'Relationships created: 7',
              'Properties set: 40',
              'Query internal execution time: 1.5 milliseconds',
            ],
          },
    );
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
      (call) =>
        isFileRecordRead(call)
          ? {}
          : {
              data: [{ removedSymbolIds: ['s'], sweepScaffoldNodes: 1, sweepScaffoldEdges: 5 }],
              meta: ['Nodes created: 4', 'Nodes deleted: 6', 'Relationships created: 12'],
            },
      () => plan([statement('DEL')], scope),
    );
    const receipt = await store.write({ kind: 'delete-file', file: FILE, seq: 1 });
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

  // Round two (review 1.2): values other than 1, summed over rows, and counts netted to 0.
  it('sums the scaffold over every row it is given (decision 196)', async () => {
    const { store } = await openStore((call) =>
      isFileRecordRead(call)
        ? {}
        : {
            data: [
              // Sabotage (sprint 80): both rows carry edges, so keeping only the last row's fails.
              { sweepScaffoldNodes: 2, sweepScaffoldEdges: 1 },
              { sweepScaffoldNodes: 3, sweepScaffoldEdges: 4 },
            ],
            meta: ['Nodes created: 5', 'Nodes deleted: 8', 'Relationships created: 5'],
          },
    );
    const receipt = await store.write(replaceFile(1));
    expect([receipt.nodesWritten, receipt.edgesWritten, receipt.nodesDeleted]).toEqual([0, 0, 3]);
  });

  // Round two (review 1.1): each column counts on its own; one that is no count nets nothing.
  it.each([
    ['the edges are not', { sweepScaffoldNodes: 2, sweepScaffoldEdges: -1 }, [2, 12, 4]],
    ['the nodes are not', { sweepScaffoldNodes: null, sweepScaffoldEdges: 5 }, [4, 7, 6]],
  ])('nets each scaffold column alone when %s a count (decision 196)', async (_what, row, net) => {
    const { store } = await openStore((call) =>
      isFileRecordRead(call)
        ? {}
        : {
            data: [row],
            meta: ['Nodes created: 4', 'Nodes deleted: 6', 'Relationships created: 12'],
          },
    );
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
    const { store } = await openStore((call) =>
      isFileRecordRead(call)
        ? {}
        : {
            data: [row],
            meta: ['Nodes created: 4', 'Nodes deleted: 6', 'Relationships created: 12'],
          },
    );
    const receipt = await store.write(replaceFile(1));
    expect([receipt.nodesWritten, receipt.edgesWritten, receipt.nodesDeleted]).toEqual([4, 12, 6]);
  });

  it('reports 0 for a count the reply does not carry', async () => {
    const { store } = await openStore(() => ({}));
    const receipt = await store.write(replaceFile(1));
    expect([receipt.nodesWritten, receipt.edgesWritten, receipt.nodesDeleted]).toEqual([0, 0, 0]);
  });

  it('names the swept SYMBOLs from the reply, sorted by code unit, each once (INV-25)', async () => {
    const { store } = await openStore((call) =>
      isFileRecordRead(call)
        ? {}
        : { data: [{ removedSymbolIds: ['b.z', 'B.a', 'b.z'] }, { removedSymbolIds: ['a'] }] },
    );
    const receipt = await store.write(replaceFile(1));
    expect(receipt.removedSymbolIds).toEqual(['B.a', 'a', 'b.z']);
  });

  it('leaves removedSymbolIds absent when the sweep removed none', async () => {
    const { store } = await openStore((call) =>
      isFileRecordRead(call) ? {} : { data: [{ removedSymbolIds: [] }] },
    );
    const receipt = await store.write(replaceFile(1));
    expect('removedSymbolIds' in receipt).toBe(false);
  });

  it('refuses a replace-file planned as two statements before anything reaches the server', async () => {
    const { store, calls } = await openStore(
      () => ({}),
      () => plan([statement('A'), statement('B')]),
    );
    const error = await store.write(replaceFile(1)).catch((e: unknown) => e);
    expect(storeErrorCode(error)).toBe('WRITE_SHAPE_VIOLATION');
    expect(calls.filter((call) => call.method === 'query')).toEqual([]);
  });

  it('refuses a delete-file planned as zero statements (INV-3)', async () => {
    const { store, calls } = await openStore(
      () => ({}),
      () => plan([]),
    );
    const error = await store
      .write({ kind: 'delete-file', file: FILE, seq: 1 })
      .catch((e: unknown) => e);
    expect(storeErrorCode(error)).toBe('WRITE_SHAPE_VIOLATION');
    expect(calls.filter((call) => call.method === 'query')).toEqual([]);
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
      (call) => (isFileRecordRead(call) ? {} : { meta: ['Nodes deleted: 4'] }),
      () => plan([statement('DEL')], scope),
    );
    await store.write({ kind: 'delete-file', file: FILE, seq: 1 });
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
    const { store } = await openStore(
      (call) => {
        if (isFileRecordRead(call)) return {};
        throw failure;
      },
      () => plan([statement('DEL')], { kind: 'file', file: FILE }),
    );
    const error = await store.write(replaceFile(1)).catch((e: unknown) => e);
    expect(vi.mocked(toStoreError)).toHaveBeenCalledWith(failure, 'replace-file src/a.py');
    expect(storeErrorCode(error)).toBe('TIMEOUT');
    expect(store.auditLog()).toEqual([]);
  });

  it('lets a planner StoreError through unchanged', async () => {
    const refusal = Object.assign(new Error('rows'), { name: 'StoreError', code: 'CAPACITY' });
    const { store } = await openStore(
      () => ({}),
      () => {
        throw refusal;
      },
    );
    await expect(store.write(replaceFile(1))).rejects.toBe(refusal);
  });
});

const stored =
  (seq: unknown, revision?: unknown): Responder =>
  (call) =>
    isFileRecordRead(call) ? { data: [{ seq, revision_id: revision }] } : {};

function revisionResponder(opts: {
  readonly revision: string;
  readonly edges?: readonly Record<string, unknown>[];
  readonly carriers?: readonly Record<string, unknown>[];
}): Responder {
  return (call) => {
    if (isFileRecordRead(call)) return { data: [{ seq: 3, revision_id: opts.revision }] };
    if (call.method === 'roQuery' && call.cypher.includes('type(r) IN $types')) {
      return { data: opts.edges ?? [] };
    }
    if (call.method === 'roQuery' && call.cypher.includes('n.resolution_status')) {
      return { data: opts.carriers ?? [] };
    }
    return {};
  };
}

describe('write: stale-seq (INV-13)', () => {
  it.each([7, 6, 0])(
    'a replace-file at seq %i against stored seq 7 is applied:false stale-seq, with no plan and no write',
    async (seq) => {
      const { store, calls, planner } = await openStore(stored(7, 'r1'));
      const receipt = await store.write(replaceFile(seq));
      expect(receipt).toEqual({
        applied: false,
        notApplied: { reason: 'stale-seq', current: 7 },
        nodesWritten: 0,
        edgesWritten: 0,
        nodesDeleted: 0,
        statementCount: 1,
        durationMs: 5,
      });
      expect(planner.planned).toEqual([]);
      expect(calls.every((call) => call.method === 'roQuery')).toBe(true);
    },
  );

  it('a delete-file at a stale seq is applied:false stale-seq too', async () => {
    const { store, planner } = await openStore(stored(7));
    const receipt = await store.write({ kind: 'delete-file', file: FILE, seq: 3 });
    expect(receipt.notApplied).toEqual({ reason: 'stale-seq', current: 7 });
    expect(planner.planned).toEqual([]);
  });

  it('a seq above the stored one is written', async () => {
    const { store, planner } = await openStore(stored(7, 'r1'));
    const receipt = await store.write(replaceFile(8));
    expect(receipt.applied).toBe(true);
    expect(planner.planned).toHaveLength(1);
  });

  it('a FILE with no stored seq (never written by the code tier) takes any seq', async () => {
    const { store } = await openStore(stored(null));
    expect((await store.write(replaceFile(0, 'r1'))).applied).toBe(true);
  });

  it('a replace-file with no FILE node is WRITE_SHAPE_VIOLATION before any plan or write', async () => {
    const { store, calls, planner } = await openStore((call) =>
      isFileRecordRead(call) ? { data: [] } : {},
    );
    const failure = await store.write(replaceFile(1)).catch((error: unknown) => error);
    expect(storeErrorCode(failure)).toBe('WRITE_SHAPE_VIOLATION');
    expect(planner.planned).toEqual([]);
    expect(calls.every((call) => call.method === 'roQuery')).toBe(true);
  });

  it('a delete-file with no FILE node is still planned (MemoryStore deletes the owned subgraph)', async () => {
    const { store, planner } = await openStore((call) =>
      isFileRecordRead(call) ? { data: [] } : {},
    );
    expect((await store.write({ kind: 'delete-file', file: FILE, seq: 1 })).applied).toBe(true);
    expect(planner.planned).toHaveLength(1);
  });

  it('reads the FILE record through roQuery with the file as a parameter', async () => {
    const { store, calls } = await openStore(stored(1));
    await store.write(replaceFile(2));
    const [read] = calls;
    expect(read?.method).toBe('roQuery');
    expect(read?.params).toEqual({ file: 'src/a.py' });
    expect(read?.cypher).not.toContain('src/a.py');
  });
});

/** The pre-read sees `first`; the guarded write returns no row; the re-read sees `second`. */
function raced(
  first: readonly Record<string, unknown>[],
  second: readonly Record<string, unknown>[],
): Responder {
  let reads = 0;
  return (call): Reply => {
    if (isFileRecordRead(call)) {
      reads += 1;
      return { data: reads === 1 ? first : second };
    }
    return call.method === 'query' ? { data: [], meta: ['Nodes created: 0'] } : {};
  };
}

describe('write: the statement guard decides, not the pre-read (INV-13, review fix)', () => {
  it('another writer passes the seq between the pre-read and the write: stale-seq, no audit', async () => {
    const { store } = await openStore(
      raced([{ seq: 3, revision_id: 'r1' }], [{ seq: 9, revision_id: 'r9' }]),
      () => plan([statement('WRITE')], { kind: 'file', file: FILE }),
    );
    const receipt = await store.write(replaceFile(5));
    expect(receipt.applied).toBe(false);
    expect(receipt.notApplied).toEqual({ reason: 'stale-seq', current: 9 });
    expect(store.auditLog()).toEqual([]);
  });

  it('the FILE is removed between the pre-read and the write: WRITE_SHAPE_VIOLATION, never applied', async () => {
    const { store } = await openStore(raced([{ seq: 3, revision_id: 'r1' }], []));
    const failure = await store.write(replaceFile(5)).catch((error: unknown) => error);
    expect(storeErrorCode(failure)).toBe('WRITE_SHAPE_VIOLATION');
    expect(store.auditLog()).toEqual([]);
  });

  it('a delete-file whose guarded statement returns no row is stale-seq', async () => {
    const { store } = await openStore(raced([{ seq: 3 }], [{ seq: 8 }]));
    const receipt = await store.write({ kind: 'delete-file', file: FILE, seq: 5 });
    expect(receipt.notApplied).toEqual({ reason: 'stale-seq', current: 8 });
  });

  it('a revision-unchanged seq advance that another writer beat is stale-seq, not revision-unchanged', async () => {
    let reads = 0;
    const { store, planner } = await openStore((call) => {
      if (isFileRecordRead(call)) {
        reads += 1;
        return { data: [{ seq: reads === 1 ? 3 : 6, revision_id: 'r1' }] };
      }
      return call.method === 'query' ? { data: [] } : {};
    });
    const receipt = await store.write(replaceFile(4, 'r1'));
    expect(receipt.notApplied).toEqual({ reason: 'stale-seq', current: 6 });
    expect(planner.planned).toEqual([]);
  });
});

describe('write: revision-unchanged (decisions 98, 138, 148)', () => {
  const callEdge: EdgeRow = {
    type: 'CALLS',
    fromLabel: 'CALL',
    fromKey: 'file:src/a.py:call:1',
    toLabel: 'SYMBOL',
    toKey: 'pkg.mod.f',
    properties: { confidence: 1, note: null },
  };
  const storedCallRow = {
    fromKey: 'file:src/a.py:call:1',
    type: 'CALLS',
    toLabels: ['SYMBOL'],
    toId: null,
    toFqn: 'pkg.mod.f',
    toPath: null,
    toName: null,
    props: { confidence: 1 },
  };
  const callNode: NodeRow = {
    label: 'CALL',
    key: 'file:src/a.py:call:2',
    properties: { file: 'src/a.py', resolution_status: 'unresolved', resolution_reason: null },
  };

  it('same revision, same resolve edges, same carrier: applied:false, seq advanced, no plan', async () => {
    const { store, calls, planner } = await openStore(
      revisionResponder({
        revision: 'r1',
        edges: [storedCallRow],
        carriers: [
          { id: 'file:src/a.py:call:2', resolution_status: 'unresolved', resolution_reason: null },
          { id: 'file:src/a.py:m', resolution_status: null },
        ],
      }),
    );
    const receipt = await store.write(replaceFile(4, 'r1', [callNode], [callEdge]));
    expect(receipt).toEqual({
      applied: false,
      notApplied: { reason: 'revision-unchanged', revision_id: 'r1' },
      nodesWritten: 0,
      edgesWritten: 0,
      nodesDeleted: 0,
      statementCount: 1,
      durationMs: 5,
    });
    expect(planner.planned).toEqual([]);
    const writes = calls.filter((call) => call.method === 'query');
    expect(writes).toHaveLength(1);
    expect(writes[0]?.params).toEqual({ file: 'src/a.py', seq: 4 });
    expect(writes[0]?.cypher).not.toMatch(/DELETE/);
  });

  it('asks for exactly the three resolve edge types, as a parameter', async () => {
    const { store, calls } = await openStore(revisionResponder({ revision: 'r1' }));
    await store.write(replaceFile(4, 'r1'));
    const edgeRead = calls.find((call) => call.cypher.includes('type(r) IN $types'));
    expect(edgeRead?.params).toEqual({
      file: 'src/a.py',
      types: ['CALLS', 'IMPORTS', 'INHERITS_FROM'],
    });
  });

  it('same revision but a resolve edge the store lacks: written like any other op', async () => {
    const { store, planner } = await openStore(revisionResponder({ revision: 'r1', edges: [] }));
    const receipt = await store.write(replaceFile(4, 'r1', [], [callEdge]));
    expect(receipt.applied).toBe(true);
    expect(planner.planned).toHaveLength(1);
  });

  it('same revision, same edge, different edge properties: written', async () => {
    const { store } = await openStore(
      revisionResponder({
        revision: 'r1',
        edges: [{ ...storedCallRow, props: { confidence: 0.5 } }],
      }),
    );
    expect((await store.write(replaceFile(4, 'r1', [], [callEdge]))).applied).toBe(true);
  });

  it('ignores edges outside the resolve types on the op side', async () => {
    const declares: EdgeRow = { ...callEdge, type: 'DECLARES', toLabel: 'CALL', toKey: 'x' };
    const { store } = await openStore(revisionResponder({ revision: 'r1' }));
    expect((await store.write(replaceFile(4, 'r1', [], [declares]))).applied).toBe(false);
  });

  it('same revision and edges but a changed resolution carrier: written (decision 148)', async () => {
    const { store } = await openStore(
      revisionResponder({
        revision: 'r1',
        carriers: [{ id: 'file:src/a.py:call:2', resolution_status: 'resolved' }],
      }),
    );
    expect((await store.write(replaceFile(4, 'r1', [callNode]))).applied).toBe(true);
  });

  it('a carrier on a non-file-owned row plays no part', async () => {
    const symbol: NodeRow = {
      label: 'SYMBOL',
      key: 'pkg.mod.f',
      properties: { fqn: 'pkg.mod.f', resolution_status: 'x' },
    };
    const { store } = await openStore(revisionResponder({ revision: 'r1' }));
    expect((await store.write(replaceFile(4, 'r1', [symbol]))).applied).toBe(false);
  });

  it('a different revision is written without reading the edges', async () => {
    const { store, calls } = await openStore(revisionResponder({ revision: 'r0' }));
    expect((await store.write(replaceFile(4, 'r1'))).applied).toBe(true);
    expect(calls.some((call) => call.cypher.includes('type(r) IN $types'))).toBe(false);
  });

  it('a failing seq advance is mapped and thrown', async () => {
    const failure = new Error('Connection reset');
    const base = revisionResponder({ revision: 'r1' });
    const { store } = await openStore((call) => {
      if (call.method === 'query') throw failure;
      return base(call);
    });
    await expect(store.write(replaceFile(4, 'r1'))).rejects.toMatchObject({ code: 'TIMEOUT' });
    expect(vi.mocked(toStoreError)).toHaveBeenCalledWith(failure, 'advance seq src/a.py');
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
  it('fileStates: sorted by file in code-unit order; seq -1 and revision "" when never written', async () => {
    const { store, calls } = await openStore(() => ({
      data: [
        { file: 'src/b.py', seq: 4, revision_id: 'rb', nodeCount: 6 },
        { file: 'Z.py', seq: null, revision_id: null, nodeCount: 0 },
        { file: 'src/a.py', seq: 2, revision_id: 'ra', nodeCount: 3 },
        { file: '/not/workspace', seq: 1, revision_id: 'x', nodeCount: 1 },
      ],
    }));
    expect(await store.fileStates()).toEqual([
      { file: 'Z.py', seq: -1, revision_id: '', nodeCount: 0 },
      { file: 'src/a.py', seq: 2, revision_id: 'ra', nodeCount: 3 },
      { file: 'src/b.py', seq: 4, revision_id: 'rb', nodeCount: 6 },
    ]);
    expect(calls.map((call) => call.method)).toEqual(['roQuery']);
  });

  it('nodeKeys: the label and its declared key property, duplicates kept', async () => {
    const { store, calls } = await openStore(() => ({
      data: [{ key: 'a.b' }, { key: 'a.b' }, { key: null }],
    }));
    expect(await store.nodeKeys('SYMBOL')).toEqual(['a.b', 'a.b']);
    expect(await store.nodeKeys('FILE')).toEqual(['a.b', 'a.b']);
    expect(calls.map((call) => [call.method, call.cypher])).toEqual([
      ['roQuery', 'MATCH (n:SYMBOL) RETURN n.fqn AS key'],
      ['roQuery', 'MATCH (n:FILE) RETURN n.path AS key'],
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

  it('stats: an empty reply is an empty graph', async () => {
    const { store } = await openStore(() => ({}));
    expect(await store.stats()).toEqual({ nodeCount: 0, edgeCount: 0, beyondMeasuredScale: false });
  });

  it('readFile: the FILE row and owned nodes keyed by their label, and the edges leaving them', async () => {
    const { store, calls } = await openStore((call) => {
      if (call.cypher.includes('labels(n) AS labels')) {
        return {
          data: [
            {
              labels: ['FILE'],
              props: { path: 'src/a.py', revision_id: 'r1', code_seq: 4, code_revision_id: 'r1' },
            },
            { labels: ['CPG', 'METHOD'], props: { id: 'file:src/a.py:m', file: 'src/a.py' } },
            { labels: ['CPG', 'CALL'], props: { id: 'file:src/a.py:c', file: 'src/a.py' } },
            { labels: ['CPG'], props: { id: 'unlabelled' } },
          ],
        };
      }
      return {
        data: [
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
      };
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

  it('staleNodes: ONE roQuery, sorted by id (P-B)', async () => {
    const { store, calls } = await openStore(() => ({
      data: [
        { id: 'z', file: 'src/a.py', node_revision: 'r0', file_revision: 'r1' },
        { id: 'a', file: 'src/b.py', node_revision: 'q0', file_revision: 'q1' },
        { id: 'bad', file: null, node_revision: 'x', file_revision: 'y' },
      ],
    }));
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

const importNode = (status: readonly string[]): NodeRow => ({
  label: 'IMPORT',
  key: 'file:src/a.py:import:1',
  properties: { file: 'src/a.py', resolution_status: status, target_module: ['m', ''] },
});
const storedImport = (status: readonly string[]): Record<string, unknown> => ({
  id: 'file:src/a.py:import:1',
  resolution_status: status,
  resolution_reason: null,
  target_module: ['m', ''],
});
const importsEdge = (properties: Record<string, unknown>): EdgeRow => ({
  type: 'IMPORTS',
  fromLabel: 'IMPORT',
  fromKey: 'file:src/a.py:import:1',
  toLabel: 'FILE',
  toKey: 'src/b.py',
  properties,
});

describe('write: revision-unchanged comparison details', () => {
  it('compares a string[] carrier element by element (decision 148)', async () => {
    const same = await openStore(
      revisionResponder({ revision: 'r1', carriers: [storedImport(['unresolved', ''])] }),
    );
    expect(
      (await same.store.write(replaceFile(4, 'r1', [importNode(['unresolved', ''])]))).applied,
    ).toBe(false);

    const changed = await openStore(
      revisionResponder({ revision: 'r1', carriers: [storedImport(['unresolved', ''])] }),
    );
    expect(
      (await changed.store.write(replaceFile(4, 'r1', [importNode(['unresolved', 'x'])]))).applied,
    ).toBe(true);

    const longer = await openStore(
      revisionResponder({ revision: 'r1', carriers: [storedImport(['unresolved'])] }),
    );
    expect(
      (await longer.store.write(replaceFile(4, 'r1', [importNode(['unresolved', ''])]))).applied,
    ).toBe(true);
  });

  it('a carrier on a different node id is a difference', async () => {
    const { store } = await openStore(
      revisionResponder({
        revision: 'r1',
        carriers: [{ ...storedImport(['u']), id: 'file:src/a.py:import:9' }],
      }),
    );
    expect((await store.write(replaceFile(4, 'r1', [importNode(['u'])]))).applied).toBe(true);
  });

  it('edge properties compare by value with key order aside; repeated op rows merge', async () => {
    const storedRow = {
      fromKey: 'file:src/a.py:import:1',
      type: 'IMPORTS',
      toLabels: ['FILE'],
      toId: null,
      toFqn: null,
      toPath: 'src/b.py',
      toName: null,
      props: { b: [1, { c: 2 }], a: 'x' },
    };
    const { store } = await openStore(revisionResponder({ revision: 'r1', edges: [storedRow] }));
    const receipt = await store.write(
      replaceFile(4, 'r1', [], [importsEdge({ a: 'x' }), importsEdge({ b: [1, { c: 2 }] })]),
    );
    expect(receipt.applied).toBe(false);

    const nested = await openStore(
      revisionResponder({
        revision: 'r1',
        edges: [{ ...storedRow, props: { a: 'x', b: [1, { c: 3 }] } }],
      }),
    );
    expect(
      (
        await nested.store.write(
          replaceFile(4, 'r1', [], [importsEdge({ a: 'x', b: [1, { c: 2 }] })]),
        )
      ).applied,
    ).toBe(true);
  });

  it('ignores stored rows it cannot place (no schema label, no key, malformed columns)', async () => {
    const { store } = await openStore(
      revisionResponder({
        revision: 'r1',
        edges: [
          { fromKey: 'f', type: 'CALLS', toLabels: ['CPG'], toId: 'x' },
          { fromKey: null, type: 'CALLS', toLabels: ['SYMBOL'], toFqn: 'x' },
          { fromKey: 'f', type: 'CALLS', toLabels: ['SYMBOL'], toFqn: null },
          { fromKey: 'f', type: 'CALLS', toLabels: 'SYMBOL', toFqn: 'x' },
        ],
        carriers: [{ id: null, resolution_status: 'x' }],
      }),
    );
    expect((await store.write(replaceFile(4, 'r1'))).applied).toBe(false);
  });

  it('a stored edge row with no properties map compares as {}', async () => {
    const callEdge: EdgeRow = {
      type: 'CALLS',
      fromLabel: 'CALL',
      fromKey: 'c',
      toLabel: 'SYMBOL',
      toKey: 'f',
      properties: {},
    };
    const { store } = await openStore(
      revisionResponder({
        revision: 'r1',
        edges: [{ fromKey: 'c', type: 'CALLS', toLabels: ['SYMBOL'], toFqn: 'f', props: null }],
      }),
    );
    expect((await store.write(replaceFile(4, 'r1', [], [callEdge]))).applied).toBe(false);
  });
});

describe('readFile: rows it cannot place are skipped', () => {
  it('drops nodes without a schema label, key or property map, and edges of unknown type or endpoint', async () => {
    const { store } = await openStore((call) => {
      if (call.cypher.includes('labels(n) AS labels')) {
        return {
          data: [
            { labels: ['FILE'], props: { path: 'src/a.py' } },
            { labels: ['METHOD'], props: null },
            { labels: ['METHOD', 'CPG'], props: { file: 'src/a.py' } },
          ],
        };
      }
      const base = {
        fromLabels: ['FILE'],
        fromId: null,
        fromPath: 'src/a.py',
        props: null,
        toLabels: ['SYMBOL'],
        toFqn: 'pkg.f',
      };
      return {
        data: [
          { ...base, type: 'BOGUS' },
          { ...base, type: 'SOURCE_FILE', toFqn: null },
          { ...base, type: 'SOURCE_FILE', fromPath: null },
          { ...base, type: 'SOURCE_FILE', toLabels: ['CPG'] },
          { ...base, type: 7 },
          { ...base, type: 'DEFINES' },
        ],
      };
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
      call.cypher.includes('labels(n) AS labels')
        ? {
            data: [
              { labels: ['CPG', 'METHOD'], props: { id: 'b' } },
              { labels: ['CPG', 'METHOD'], props: { id: 'a' } },
            ],
          }
        : {},
    );
    expect((await store.readFile(FILE)).nodes.map((node) => node.key)).toEqual(['a', 'b']);
  });
});

// ── readAll (controller decision 198a; FalkorStore.readAll in types.ts) ──
// A fake graph answers by the reads' parameters: the read without `from`/`to` is the ceiling (one
// row, `top`: the highest internal id, null when empty); a window read has `from` (inclusive) and
// `to` (exclusive) and is the edge read when its Cypher contains `->` (rows: type, props and the
// endpoints' labels, id, path, fqn and name, as readFile's), else the node read (rows: labels,
// props). Expected payloads come from the types.ts text and MemoryStore's shape, never from a run.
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
const endpoint = (prefix: 'from' | 'to', node: FakeNode | undefined): Record<string, unknown> => ({
  [`${prefix}Labels`]: node?.labels ?? [],
  [`${prefix}Id`]: node?.props['id'] ?? null,
  [`${prefix}Path`]: node?.props['path'] ?? null,
  [`${prefix}Fqn`]: node?.props['fqn'] ?? null,
  [`${prefix}Name`]: node?.props['name'] ?? null,
});
const windowOf = (call: Call): readonly [number, number] | undefined => {
  const from = call.params?.['from'];
  const to = call.params?.['to'];
  return typeof from === 'number' && typeof to === 'number' ? [from, to] : undefined;
};
function fakeGraph(nodes: readonly FakeNode[], edges: readonly FakeEdge[] = []): Responder {
  const byNid = new Map(nodes.map((node): [number, FakeNode] => [node.nid, node]));
  return (call) => {
    const window = windowOf(call);
    if (window === undefined) {
      return { data: [{ top: nodes.length > 0 ? Math.max(...nodes.map((n) => n.nid)) : null }] };
    }
    const [from, to] = window;
    const inside = (nid: number): boolean => nid >= from && nid < to;
    if (call.cypher.includes('->')) {
      return {
        data: edges
          .filter((x) => inside(x.from))
          .map((x) => ({
            ...endpoint('from', byNid.get(x.from)),
            type: x.type,
            props: { ...x.props },
            ...endpoint('to', byNid.get(x.to)),
          })),
      };
    }
    return {
      data: nodes
        .filter((n) => inside(n.nid))
        .map((n) => ({ labels: [...n.labels], props: { ...n.props } })),
    };
  };
}
const windows = (calls: readonly Call[], edgesToo: boolean): string[] =>
  calls
    .filter((call) => windowOf(call) !== undefined && call.cypher.includes('->') === edgesToo)
    .map((call) => (windowOf(call) ?? []).join('-'));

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
  const GRAPH = fakeGraph(
    [DIR, FILE_A, METHOD_F, SYM_F, TAG_SOURCE, META, CALL_F],
    [
      fedge(0, 'HAS_ENTRY', 1),
      fedge(2, 'DEFINES', 3),
      fedge(6, 'CALLS', 3, { status: 'resolved' }),
      fedge(2, 'SOURCE_FILE', 1),
      fedge(3, 'TAGGED_BY', 4),
      fedge(2, 'DECLARES', 6),
    ],
  );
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

  it('reads the ceiling, then each window [from, to) from 0 through it, nodes and edges, every read RO with queryTimeoutMs', async () => {
    const { store, calls } = await openStore(GRAPH, undefined, {
      readPageSize: 2,
      queryTimeoutMs: 4321,
    });
    await store.readAll();
    expect(windows(calls, false)).toEqual(['0-2', '2-4', '4-6', '6-8']);
    expect(windows(calls, true)).toEqual(['0-2', '2-4', '4-6', '6-8']);
    expect(calls).toHaveLength(9);
    // The ceiling is read once, first.
    expect(calls.map((call) => windowOf(call) === undefined).indexOf(true)).toBe(0);
    expect(calls.filter((call) => windowOf(call) === undefined)).toHaveLength(1);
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

  it('an empty graph is the ceiling read alone', async () => {
    const { store, calls } = await openStore(fakeGraph([]));
    expect(await store.readAll()).toStrictEqual({ seq: -1, nodes: [], edges: [] });
    expect(calls).toHaveLength(1);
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
    ['the ceiling', (call: Call) => windowOf(call) === undefined],
    ['a node window', (call: Call) => windowOf(call) !== undefined && !call.cypher.includes('->')],
    ['an edge window', (call: Call) => windowOf(call) !== undefined && call.cypher.includes('->')],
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
});
