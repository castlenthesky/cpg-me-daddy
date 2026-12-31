// DB-free half of U5.1.1's bootstrap acceptance: bootstrapSchema/readSchemaVersion against a plain
// fake FalkorGraphClient that records every call. Expected values are hand-written from the spec
// (07-milestones U5.1.1; C-STORE INV-17/18) and the archive's tests (27361a3
// packages/engine/test/{unit/store,integration}/bootstrap.test.ts), never from running this code.

import { CPG_SCHEMA } from '@cpg/model';
import { describe, expect, it, vi } from 'vitest';
import { storeErrorCode } from '../error';
import { bootstrapSchema, readSchemaVersion } from './bootstrap';
import type { FalkorGraphClient, QueryOptions, Timed } from './types';

interface IndexRow {
  label: string;
  properties: string[];
}
interface ConstraintRow {
  type: string;
  label: string;
  properties: string[];
  status: string;
}
interface MetaRow {
  schema_version: number | null;
  /** L2d (decision 256): the optional tiers the graph holds; absent or null on a pre-L2d graph. */
  tiers?: readonly string[] | null;
  /** Sprint 89e (INV-28): the graph-wide write counter; absent on a graph before it. */
  write_seq?: number;
}
interface State {
  indexRows: IndexRow[];
  constraintRows: ConstraintRow[];
  metaRows: MetaRow[];
}

type Call =
  | {
      kind: 'query' | 'roQuery';
      cypher: string;
      params: Readonly<Record<string, unknown>> | undefined;
      opts: QueryOptions | undefined;
    }
  | { kind: 'raw'; args: readonly string[] }
  | { kind: 'dropGraph' }
  | { kind: 'sleep'; ms: number };

const GRAPH = 'cpg_unit';
const ALL_INDEXES = [
  'CPG(id)',
  'CPG(file)',
  'FILE(path)',
  'DIRECTORY(path)',
  'SYMBOL(fqn)',
  'PACKAGE(purl)',
];
const CREATE_INDEX_STATEMENTS = [
  'CREATE INDEX FOR (n:CPG) ON (n.id)',
  'CREATE INDEX FOR (n:CPG) ON (n.file)',
  'CREATE INDEX FOR (n:FILE) ON (n.path)',
  'CREATE INDEX FOR (n:DIRECTORY) ON (n.path)',
  'CREATE INDEX FOR (n:SYMBOL) ON (n.fqn)',
  'CREATE INDEX FOR (n:PACKAGE) ON (n.purl)',
];
const CONSTRAINT_ARGS = [
  'GRAPH.CONSTRAINT',
  'CREATE',
  GRAPH,
  'UNIQUE',
  'NODE',
  'SYMBOL',
  'PROPERTIES',
  '1',
  'fqn',
];
// Schema version 15: PACKAGE is merged on its purl, UNIQUE as SYMBOL is on its fqn.
const PACKAGE_CONSTRAINT_ARGS = [
  'GRAPH.CONSTRAINT',
  'CREATE',
  GRAPH,
  'UNIQUE',
  'NODE',
  'PACKAGE',
  'PROPERTIES',
  '1',
  'purl',
];
const BOTH_CONSTRAINTS = ['UNIQUE SYMBOL(fqn)', 'UNIQUE PACKAGE(purl)'];

function timed<T>(data: readonly unknown[]): Timed<T> {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test-only fake: each caller names the row shape.
  return { data: data as T[], wallMs: 0, serverMs: 0, meta: [], columns: [] };
}

/** db.indexes() as FalkorDB returns it for a bootstrapped graph: ONE merged row per label. */
function bootstrappedIndexRows(): IndexRow[] {
  return [
    { label: 'CPG', properties: ['id', 'file'] },
    { label: 'FILE', properties: ['path'] },
    { label: 'DIRECTORY', properties: ['path'] },
    { label: 'SYMBOL', properties: ['fqn'] },
    { label: 'PACKAGE', properties: ['purl'] },
  ];
}

function operationalConstraint(): ConstraintRow {
  return { type: 'UNIQUE', label: 'SYMBOL', properties: ['fqn'], status: 'OPERATIONAL' };
}

function operationalPackageConstraint(): ConstraintRow {
  return { type: 'UNIQUE', label: 'PACKAGE', properties: ['purl'], status: 'OPERATIONAL' };
}

interface FakeOptions {
  /** Status the row raw() seeds. Default 'PENDING'. */
  seededStatus?: string;
  /** db.constraints() reads after raw() before a PENDING row flips to OPERATIONAL. Undefined: never. */
  operationalAfterReads?: number;
  /** Thrown by the first call whose cypher includes this text. */
  failOn?: { text: string; error: unknown };
}

function fakeClient(state: State, fake: FakeOptions = {}) {
  const calls: Call[] = [];
  let constraintReadsSinceCreate = 0;
  let created = false;
  const failIf = (cypher: string): void => {
    if (fake.failOn !== undefined && cypher.includes(fake.failOn.text)) {
      throw fake.failOn.error;
    }
  };
  const client: FalkorGraphClient = {
    graphName: GRAPH,
    query<T>(cypher: string, params?: Readonly<Record<string, unknown>>, opts?: QueryOptions) {
      calls.push({ kind: 'query', cypher, params, opts });
      failIf(cypher);
      if (cypher.startsWith('MERGE (m:META_DATA)') && state.metaRows.length === 0) {
        const version = params?.version;
        const tiers = params?.tiers;
        state.metaRows = [
          {
            schema_version: typeof version === 'number' ? version : null,
            ...(Array.isArray(tiers) ? { tiers: tiers.map(String) } : {}),
          },
        ];
      }
      if (cypher.startsWith('CREATE INDEX')) {
        const match = /^CREATE INDEX FOR \(n:(\w+)\) ON \(n\.(\w+)\)$/.exec(cypher);
        const [, label = '', property = ''] = match ?? [];
        const row = state.indexRows.find((r) => r.label === label);
        if (row === undefined) {
          state.indexRows.push({ label, properties: [property] });
        } else {
          row.properties.push(property);
        }
      }
      return Promise.resolve(timed<T>([]));
    },
    roQuery<T>(cypher: string, params?: Readonly<Record<string, unknown>>, opts?: QueryOptions) {
      calls.push({ kind: 'roQuery', cypher, params, opts });
      failIf(cypher);
      if (cypher.includes('db.indexes')) {
        return Promise.resolve(timed<T>(structuredClone(state.indexRows)));
      }
      if (cypher.includes('db.constraints')) {
        if (created) {
          constraintReadsSinceCreate += 1;
          const after = fake.operationalAfterReads;
          if (after !== undefined && constraintReadsSinceCreate > after) {
            for (const row of state.constraintRows) {
              if (row.status === 'PENDING') {
                row.status = 'OPERATIONAL';
              }
            }
          }
        }
        return Promise.resolve(timed<T>(structuredClone(state.constraintRows)));
      }
      if (cypher.includes('META_DATA')) {
        return Promise.resolve(timed<T>(structuredClone(state.metaRows)));
      }
      return Promise.reject(new Error(`fake: unexpected read ${cypher}`));
    },
    raw<T>(args: readonly string[]) {
      calls.push({ kind: 'raw', args });
      created = true;
      state.constraintRows.push({
        type: args[3] ?? '',
        label: args[5] ?? '',
        properties: args.slice(8),
        status: fake.seededStatus ?? 'PENDING',
      });
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test-only fake of the PENDING reply.
      return Promise.resolve('PENDING' as T);
    },
    listGraphs() {
      return Promise.resolve([GRAPH]);
    },
    dropGraph() {
      calls.push({ kind: 'dropGraph' });
      state.indexRows = [];
      state.constraintRows = [];
      state.metaRows = [];
      return Promise.resolve();
    },
    close() {
      return Promise.resolve();
    },
  };
  const sleep = (ms: number): Promise<void> => {
    calls.push({ kind: 'sleep', ms });
    return Promise.resolve();
  };
  return { client, calls, sleep };
}

function writes(calls: readonly Call[]): string[] {
  return calls.flatMap((c) => (c.kind === 'query' ? [c.cypher] : []));
}

function freshState(): State {
  return { indexRows: [], constraintRows: [], metaRows: [] };
}

/**
 * L2d (decision 256): a bootstrapped graph records its tiers; by default the tier on, ['cfg']. `{}` is
 * a graph with no record (any pre-L2d one).
 */
function bootstrappedState(
  version: number = CPG_SCHEMA.version,
  record: { readonly tiers?: readonly string[] | null } = { tiers: ['cfg'] },
): State {
  return {
    indexRows: bootstrappedIndexRows(),
    constraintRows: [operationalConstraint(), operationalPackageConstraint()],
    metaRows: [{ schema_version: version, ...record }],
  };
}

/** Index in `calls` of the first call matching `pred`; fails the test when absent. */
function at(calls: readonly Call[], pred: (c: Call) => boolean): number {
  const i = calls.findIndex(pred);
  expect(i).toBeGreaterThanOrEqual(0);
  return i;
}

describe('bootstrapSchema: indexes', () => {
  it('creates every declared index on a fresh graph, one CREATE INDEX per property', async () => {
    const { client, calls, sleep } = fakeClient(freshState(), { seededStatus: 'OPERATIONAL' });
    const report = await bootstrapSchema(client, { sleep });
    expect(report.indexesCreated).toEqual(ALL_INDEXES);
    expect(report.indexesExisting).toEqual([]);
    expect(writes(calls).filter((w) => w.startsWith('CREATE INDEX'))).toEqual(
      CREATE_INDEX_STATEMENTS,
    );
  });

  it('regression: a merged multi-property row (CPG [id, file]) satisfies both CPG indexes', async () => {
    const { client, calls, sleep } = fakeClient(bootstrappedState());
    const report = await bootstrapSchema(client, { sleep });
    expect(report.indexesCreated).toEqual([]);
    expect(report.indexesExisting).toEqual(ALL_INDEXES);
    expect(writes(calls).some((w) => w.startsWith('CREATE INDEX'))).toBe(false);
  });

  it('creates only the missing property on a label that already has another indexed', async () => {
    const state = bootstrappedState();
    state.indexRows = [
      { label: 'CPG', properties: ['id'] },
      { label: 'FILE', properties: ['path'] },
      { label: 'DIRECTORY', properties: ['path'] },
      { label: 'SYMBOL', properties: ['fqn'] },
      { label: 'PACKAGE', properties: ['purl'] },
    ];
    const { client, calls, sleep } = fakeClient(state);
    const report = await bootstrapSchema(client, { sleep });
    expect(report.indexesCreated).toEqual(['CPG(file)']);
    expect(writes(calls).filter((w) => w.startsWith('CREATE INDEX'))).toEqual([
      'CREATE INDEX FOR (n:CPG) ON (n.file)',
    ]);
  });

  it('a second run against an already-bootstrapped graph creates and writes nothing', async () => {
    const { client, calls, sleep } = fakeClient(bootstrappedState());
    const report = await bootstrapSchema(client, { sleep });
    expect(report.constraintsCreated).toEqual([]);
    expect(report.constraintsExisting).toEqual(BOTH_CONSTRAINTS);
    expect(report.schemaVersion.action).toBe('matched');
    expect(writes(calls)).toEqual([]);
    expect(calls.some((c) => c.kind === 'raw' || c.kind === 'dropGraph')).toBe(false);
  });
});

describe('bootstrapSchema: constraint', () => {
  it('sends the exact GRAPH.CONSTRAINT CREATE argument array, after the SYMBOL(fqn) index', async () => {
    const { client, calls, sleep } = fakeClient(freshState(), { seededStatus: 'OPERATIONAL' });
    const report = await bootstrapSchema(client, { sleep });
    const raws = calls.flatMap((c) => (c.kind === 'raw' ? [c.args] : []));
    expect(raws).toEqual([CONSTRAINT_ARGS, PACKAGE_CONSTRAINT_ARGS]);
    expect(report.constraintsCreated).toEqual(BOTH_CONSTRAINTS);
    const symbolIndex = at(
      calls,
      (c) => c.kind === 'query' && c.cypher === 'CREATE INDEX FOR (n:SYMBOL) ON (n.fqn)',
    );
    const constraint = at(calls, (c) => c.kind === 'raw');
    expect(symbolIndex).toBeLessThan(constraint);
  });

  it('polls a PENDING reply through to OPERATIONAL with the injected sleep', async () => {
    const { client, calls, sleep } = fakeClient(freshState(), { operationalAfterReads: 3 });
    const report = await bootstrapSchema(client, {
      sleep,
      constraintPollIntervalMs: 7,
      constraintTimeoutMs: 1000,
    });
    expect(report.constraintsCreated).toEqual(BOTH_CONSTRAINTS);
    // Reads 1..3 after raw() see PENDING (3 reads: the first check plus 2 polls), read 4 sees
    // OPERATIONAL: 3 sleeps of the configured interval, and the sleeps come after raw().
    const sleeps = calls.flatMap((c) => (c.kind === 'sleep' ? [c.ms] : []));
    expect(sleeps).toEqual([7, 7, 7]);
    expect(at(calls, (c) => c.kind === 'raw')).toBeLessThan(at(calls, (c) => c.kind === 'sleep'));
  });

  it('without an injected sleep, waits the poll interval on the real timer', async () => {
    vi.useFakeTimers();
    try {
      const { client, calls } = fakeClient(freshState(), { operationalAfterReads: 1 });
      let settled = false;
      const done = bootstrapSchema(client, {
        constraintPollIntervalMs: 50,
        constraintTimeoutMs: 1000,
      }).finally(() => {
        settled = true;
      });
      // One PENDING read, then the default sleep holds the poll until 50 ms have passed.
      await vi.advanceTimersByTimeAsync(49);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      const report = await done;
      expect(report.constraintsCreated).toEqual(BOTH_CONSTRAINTS);
      expect(calls.some((c) => c.kind === 'sleep')).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('throws StoreError SCHEMA_INVALID when the constraint never leaves PENDING', async () => {
    const { client, calls, sleep } = fakeClient(freshState());
    const error: unknown = await bootstrapSchema(client, {
      sleep,
      constraintTimeoutMs: 20,
      constraintPollIntervalMs: 5,
    }).catch((e: unknown) => e);
    expect(storeErrorCode(error)).toBe('SCHEMA_INVALID');
    expect(error).toMatchObject({
      message: expect.stringMatching(/did not reach OPERATIONAL.*PENDING/),
    });
    // Bounded by the timeout: 20ms / 5ms = 4 sleeps, no more.
    expect(calls.filter((c) => c.kind === 'sleep')).toHaveLength(4);
    // META_DATA is not written for a graph whose constraint failed.
    expect(writes(calls).some((w) => w.includes('META_DATA'))).toBe(false);
  });

  it('throws StoreError SCHEMA_INVALID as soon as the constraint reports FAILED', async () => {
    const { client, calls, sleep } = fakeClient(freshState(), { seededStatus: 'FAILED' });
    const error: unknown = await bootstrapSchema(client, { sleep }).catch((e: unknown) => e);
    expect(storeErrorCode(error)).toBe('SCHEMA_INVALID');
    expect(error).toMatchObject({ message: expect.stringMatching(/FAILED/) });
    expect(calls.filter((c) => c.kind === 'sleep')).toHaveLength(0);
  });

  it('an existing constraint row left FAILED is an error, not "existing"', async () => {
    const state = bootstrappedState();
    state.constraintRows = [{ ...operationalConstraint(), status: 'FAILED' }];
    const { client, calls, sleep } = fakeClient(state);
    const error: unknown = await bootstrapSchema(client, { sleep }).catch((e: unknown) => e);
    expect(storeErrorCode(error)).toBe('SCHEMA_INVALID');
    expect(calls.some((c) => c.kind === 'raw')).toBe(false);
  });

  it('a constraint on another property is not mistaken for UNIQUE SYMBOL(fqn)', async () => {
    const state = bootstrappedState();
    state.constraintRows = [
      { ...operationalConstraint(), properties: ['name'] },
      operationalPackageConstraint(),
    ];
    const { client, calls, sleep } = fakeClient(state, { seededStatus: 'OPERATIONAL' });
    const report = await bootstrapSchema(client, { sleep });
    expect(report.constraintsCreated).toEqual(['UNIQUE SYMBOL(fqn)']);
    expect(calls.filter((c) => c.kind === 'raw')).toHaveLength(1);
  });
});

// Sprint 89e (C-STORE INV-28, controller decision 285): META_DATA.write_seq is created with the
// singleton, as a parameter: 0 for a new graph; on a rebuild, the value the dropped graph's META_DATA
// held + 1, read before the drop, so the counter never goes back; 0 when that META_DATA held none.
/** The bootstrap's one META_DATA write. */
function onlyMetaWrite(calls: readonly Call[]): Extract<Call, { kind: 'query' | 'roQuery' }> {
  const meta = calls.find((c) => c.kind === 'query' && c.cypher.includes('META_DATA'));
  if (meta?.kind !== 'query') throw new Error('no META_DATA write');
  return meta;
}

describe('bootstrapSchema: META_DATA.write_seq (INV-28)', () => {
  it('a new graph: the MERGE sets write_seq from the parameter writeSeq 0, never a literal', async () => {
    const state = bootstrappedState();
    state.metaRows = [];
    const { client, calls, sleep } = fakeClient(state);
    await bootstrapSchema(client, { sleep });
    const meta = onlyMetaWrite(calls);
    expect(meta.cypher).toContain('m.write_seq = $writeSeq');
    expect(meta.params?.writeSeq).toBe(0);
  });

  it('a rebuild carries the dropped graph write_seq + 1, read before the drop', async () => {
    const state = bootstrappedState(CPG_SCHEMA.version - 1);
    state.metaRows = [{ schema_version: CPG_SCHEMA.version - 1, tiers: ['cfg'], write_seq: 41 }];
    const { client, calls, sleep } = fakeClient(state, { seededStatus: 'OPERATIONAL' });
    expect((await bootstrapSchema(client, { sleep })).schemaVersion.action).toBe('rebuilt');
    const read = calls.findIndex((c) => c.kind === 'roQuery' && c.cypher.includes('META_DATA'));
    const drop = calls.findIndex((c) => c.kind === 'dropGraph');
    expect(read).toBeGreaterThanOrEqual(0);
    expect(read).toBeLessThan(drop);
    expect(onlyMetaWrite(calls).params?.writeSeq).toBe(42);
  });

  // Round two (review): a stored 0 is a value, not "none".
  it('a rebuild of a graph whose write_seq is 0 carries 1', async () => {
    const state = bootstrappedState(CPG_SCHEMA.version - 1);
    state.metaRows = [{ schema_version: CPG_SCHEMA.version - 1, tiers: ['cfg'], write_seq: 0 }];
    const { client, calls, sleep } = fakeClient(state, { seededStatus: 'OPERATIONAL' });
    expect((await bootstrapSchema(client, { sleep })).schemaVersion.action).toBe('rebuilt');
    expect(onlyMetaWrite(calls).params?.writeSeq).toBe(1);
  });

  it('a rebuild of a tiers mismatch carries it too', async () => {
    const state = bootstrappedState();
    state.metaRows = [{ schema_version: CPG_SCHEMA.version, tiers: [], write_seq: 7 }];
    const { client, calls, sleep } = fakeClient(state, { seededStatus: 'OPERATIONAL' });
    expect((await bootstrapSchema(client, { sleep })).schemaVersion.action).toBe('rebuilt');
    expect(onlyMetaWrite(calls).params?.writeSeq).toBe(8);
  });

  it('a rebuild of a META_DATA with no write_seq (a graph before it) starts at 0', async () => {
    const { client, calls, sleep } = fakeClient(bootstrappedState(CPG_SCHEMA.version - 1), {
      seededStatus: 'OPERATIONAL',
    });
    expect((await bootstrapSchema(client, { sleep })).schemaVersion.action).toBe('rebuilt');
    expect(onlyMetaWrite(calls).params?.writeSeq).toBe(0);
  });

  it('a matched graph writes no META_DATA, so write_seq stays', async () => {
    const state = bootstrappedState();
    state.metaRows = [{ schema_version: CPG_SCHEMA.version, tiers: ['cfg'], write_seq: 5 }];
    const { client, calls, sleep } = fakeClient(state);
    expect((await bootstrapSchema(client, { sleep })).schemaVersion.action).toBe('matched');
    expect(writes(calls)).toEqual([]);
  });
});

// Sprint 15D (loop 15 decision 712; the controller's point C1.7).
describe('bootstrapSchema: a rebuild that was asked for', () => {
  it('drops and recreates a graph that matches, in the order of any rebuild; the counter goes on', async () => {
    const state = bootstrappedState();
    state.metaRows = [{ schema_version: CPG_SCHEMA.version, tiers: ['cfg'], write_seq: 5 }];
    const { client, calls, sleep } = fakeClient(state, { seededStatus: 'OPERATIONAL' });
    const report = await bootstrapSchema(client, { sleep, rebuild: true });
    expect(report.schemaVersion).toEqual({
      expected: CPG_SCHEMA.version,
      found: CPG_SCHEMA.version,
      action: 'rebuilt',
    });
    expect(report.indexesCreated).toEqual(ALL_INDEXES);
    expect(calls.filter((c) => c.kind === 'dropGraph')).toHaveLength(1);
    const drop = at(calls, (c) => c.kind === 'dropGraph');
    const ret = at(calls, (c) => c.kind === 'query' && c.cypher === 'RETURN 1');
    const firstIndex = at(calls, (c) => c.kind === 'query' && c.cypher.startsWith('CREATE INDEX'));
    expect([drop < ret, ret < firstIndex]).toEqual([true, true]);
    expect(onlyMetaWrite(calls).params?.writeSeq).toBe(6);
  });

  it('drops a graph with no META_DATA too: whatever the key holds goes', async () => {
    const state = bootstrappedState();
    state.metaRows = [];
    const { client, calls, sleep } = fakeClient(state, { seededStatus: 'OPERATIONAL' });
    const report = await bootstrapSchema(client, { sleep, rebuild: true });
    expect(report.schemaVersion).toMatchObject({ found: undefined, action: 'rebuilt' });
    expect(calls.filter((c) => c.kind === 'dropGraph')).toHaveLength(1);
    expect(onlyMetaWrite(calls).params?.writeSeq).toBe(0);
  });

  it('rebuild false drops nothing that matches', async () => {
    const { client, calls, sleep } = fakeClient(bootstrappedState());
    const report = await bootstrapSchema(client, { sleep, rebuild: false });
    expect(report.schemaVersion.action).toBe('matched');
    expect(calls.some((c) => c.kind === 'dropGraph')).toBe(false);
  });

  it.each([
    ['new', freshState(), {}],
    ['rebuilt', bootstrappedState(), { rebuild: true }],
    ['of another schema version', bootstrappedState(CPG_SCHEMA.version - 1), {}],
  ])(
    'a graph that is %s is marked unfinished by the statement that makes its META_DATA',
    async (_which, state, opts) => {
      const { client, calls, sleep } = fakeClient(state, { seededStatus: 'OPERATIONAL' });
      await bootstrapSchema(client, { sleep, ...opts });
      const [, onCreate = ''] = onlyMetaWrite(calls).cypher.split('ON CREATE SET');
      expect(onCreate).toContain('m.unfinished = true');
    },
  );
});

describe('bootstrapSchema: META_DATA.schema_version', () => {
  it('creates the singleton with the current version when absent, values as parameters', async () => {
    const state = bootstrappedState();
    state.metaRows = [];
    const { client, calls, sleep } = fakeClient(state);
    const report = await bootstrapSchema(client, { sleep, engineVersion: '9.9.9' });
    expect(report.schemaVersion).toEqual({
      expected: CPG_SCHEMA.version,
      found: undefined,
      action: 'created',
    });
    const meta = calls.find((c) => c.kind === 'query' && c.cypher.includes('META_DATA'));
    expect(meta?.kind).toBe('query');
    if (meta?.kind !== 'query') {
      return;
    }
    expect(meta.cypher.startsWith('MERGE (m:META_DATA)')).toBe(true);
    expect(meta.params?.version).toBe(CPG_SCHEMA.version);
    expect(meta.params?.engineVersion).toBe('9.9.9');
    expect(typeof meta.params?.createdAt).toBe('string');
    expect(meta.cypher).not.toContain(String(CPG_SCHEMA.version));
    expect(meta.cypher).not.toContain('9.9.9');
  });

  it("reports 'matched' and writes nothing when the version agrees", async () => {
    const { client, calls, sleep } = fakeClient(bootstrappedState());
    const report = await bootstrapSchema(client, { sleep });
    expect(report.schemaVersion).toEqual({
      expected: CPG_SCHEMA.version,
      found: CPG_SCHEMA.version,
      action: 'matched',
    });
    expect(writes(calls)).toEqual([]);
  });

  it('rebuilds on a mismatch: drop, RETURN 1, every index, the constraint, then META_DATA', async () => {
    const stale = CPG_SCHEMA.version - 1;
    const state = bootstrappedState(stale);
    const { client, calls, sleep } = fakeClient(state, { seededStatus: 'OPERATIONAL' });
    const report = await bootstrapSchema(client, { sleep });
    expect(report.schemaVersion).toEqual({
      expected: CPG_SCHEMA.version,
      found: stale,
      action: 'rebuilt',
    });
    expect(report.indexesCreated).toEqual(ALL_INDEXES);
    expect(report.constraintsCreated).toEqual(BOTH_CONSTRAINTS);
    const drop = at(calls, (c) => c.kind === 'dropGraph');
    const ret = at(calls, (c) => c.kind === 'query' && c.cypher === 'RETURN 1');
    const firstIndex = at(calls, (c) => c.kind === 'query' && c.cypher.startsWith('CREATE INDEX'));
    const constraint = at(calls, (c) => c.kind === 'raw');
    const meta = at(calls, (c) => c.kind === 'query' && c.cypher.includes('META_DATA'));
    expect([drop < ret, ret < firstIndex, firstIndex < constraint, constraint < meta]).toEqual([
      true,
      true,
      true,
      true,
    ]);
    expect(state.metaRows).toEqual([{ schema_version: CPG_SCHEMA.version, tiers: ['cfg'] }]);
  });

  // Controller decision 193 (4) (BMO-156 78b): a graph a pre-78b engine wrote at schema_version 3 is
  // dropped and rebuilt on open (it holds no nested METHOD or TYPE_DECL), never read as current. Decision
  // 220 (CPG layers phase 1) admits the statement tier at version 5, so a version-4 graph is rebuilt too.
  // L2c (controller decision 242): version 6, the extractor writes the tier, so a version-5 graph (no
  // tier) is rebuilt rather than mixing files with and without it. L3: version 7, the extractor writes
  // CDG, so a version-6 graph (no CDG) is rebuilt by the same rule. L3c (controller decision 270):
  // version 8, every IMPORT carries bound_names and bound_imports, so a version-7 graph is rebuilt too.
  // Sprint 89c (controller decisions 272, 273): the next version, every TYPE_DECL carries base_names
  // and bases_complete, so a version-8 graph is rebuilt too. The current version is CPG_SCHEMA's (its
  // literal lives in schema.test alone, so a concurrent bump merges without touching this file).
  // L4b.2 (controller decision 281): version 10, statement-level REACHING_DEF, so a version-9 graph
  // (the sparse edges only) is rebuilt too.
  it.each([3, 4, 5, 6, 7, 8, 9])(
    'a graph written at schema_version %i is dropped and rebuilt at the current version (decisions 193 (4), 220, 242, 270, 272, 281)',
    async (found) => {
      expect(found).toBeLessThan(CPG_SCHEMA.version);
      const state = bootstrappedState(found);
      const { client, calls, sleep } = fakeClient(state, { seededStatus: 'OPERATIONAL' });
      const report = await bootstrapSchema(client, { sleep });
      expect(report.schemaVersion).toEqual({
        expected: CPG_SCHEMA.version,
        found,
        action: 'rebuilt',
      });
      expect(calls.filter((c) => c.kind === 'dropGraph')).toHaveLength(1);
      expect(state.metaRows).toEqual([{ schema_version: CPG_SCHEMA.version, tiers: ['cfg'] }]);
    },
  );

  it('a newer recorded version is a mismatch too (rebuild, never a silent downgrade)', async () => {
    const { client, calls, sleep } = fakeClient(bootstrappedState(CPG_SCHEMA.version + 1), {
      seededStatus: 'OPERATIONAL',
    });
    const report = await bootstrapSchema(client, { sleep });
    expect(report.schemaVersion.action).toBe('rebuilt');
    expect(calls.filter((c) => c.kind === 'dropGraph')).toHaveLength(1);
  });
});

// L2d (controller decision 256): META_DATA.tiers records the optional tiers the graph holds, sorted
// (['cfg'] with the statement tier, [] without); BootstrapOptions.tiers names the writer's, default
// ['cfg'] (C-EXTRACT: an absent tiers.cfg is the tier on). Read in the one META_DATA read with the
// version; a record that differs, or none on a graph that has META_DATA (every pre-L2d graph), drops
// and rebuilds exactly as a version change does, so no graph mixes files with and without a tier.
// BootstrapReport.tiers: expected (the writer's, sorted) and found (the record; undefined when none).
const metaWrite = (calls: readonly Call[]) =>
  calls.filter((c) => c.kind === 'query' && c.cypher.startsWith('MERGE (m:META_DATA)'));
const metaReads = (calls: readonly Call[]) =>
  calls.filter((c) => c.kind === 'roQuery' && c.cypher.includes('META_DATA'));

describe('bootstrapSchema: META_DATA.tiers (L2d, decision 256)', () => {
  it.each([
    ['by default, the tier on', undefined, ['cfg']],
    ['tiers cfg', ['cfg'], ['cfg']],
    ['no optional tier', [], []],
  ] as const)(
    'a fresh graph records its tiers as a parameter: %s',
    async (_name, tiers, recorded) => {
      const state = freshState();
      const { client, calls, sleep } = fakeClient(state, { seededStatus: 'OPERATIONAL' });
      const report = await bootstrapSchema(client, {
        sleep,
        ...(tiers === undefined ? {} : { tiers }),
      });
      expect(report.schemaVersion.action).toBe('created');
      expect(report.tiers).toEqual({ expected: recorded, found: undefined });
      const [meta] = metaWrite(calls);
      expect(meta?.kind === 'query' ? meta.params?.tiers : 'no META_DATA write').toEqual(recorded);
      expect(state.metaRows).toEqual([{ schema_version: CPG_SCHEMA.version, tiers: recorded }]);
    },
  );

  it.each([
    ['the tier on', ['cfg']],
    ['no optional tier', []],
  ] as const)('the same tiers (%s) match: nothing dropped or written', async (_name, tiers) => {
    const { client, calls, sleep } = fakeClient(bootstrappedState(CPG_SCHEMA.version, { tiers }));
    const report = await bootstrapSchema(client, { sleep, tiers });
    expect(report.schemaVersion.action).toBe('matched');
    expect(report.tiers).toEqual({ expected: tiers, found: tiers });
    expect(writes(calls)).toEqual([]);
    expect(calls.some((c) => c.kind === 'dropGraph')).toBe(false);
    expect(metaReads(calls)).toHaveLength(1);
  });

  const RECORDS: readonly (readonly [
    string,
    { readonly tiers?: readonly string[] | null },
    readonly string[],
  ])[] = [
    ['the tier on, the writer without it', { tiers: ['cfg'] }, []],
    ['no optional tier, the writer with the tier', { tiers: [] }, ['cfg']],
    ['an L2c graph, no record, the writer with the tier', {}, ['cfg']],
    ['an L2c graph, no record, the writer without the tier', {}, []],
    ['a null record', { tiers: null }, ['cfg']],
    // Round two (Opus review D3): a record that agrees on cfg but holds another tier still differs.
    ['another tier beside cfg, the writer with cfg only', { tiers: ['cfg', 'x'] }, ['cfg']],
  ];
  it.each(RECORDS)(
    'different tiers (%s) drop and rebuild at the current version',
    async (_name, record, tiers) => {
      const found = record.tiers ?? undefined;
      const state = bootstrappedState(CPG_SCHEMA.version, record);
      const { client, calls, sleep } = fakeClient(state, { seededStatus: 'OPERATIONAL' });
      const report = await bootstrapSchema(client, { sleep, tiers });
      expect(report.schemaVersion).toEqual({
        expected: CPG_SCHEMA.version,
        found: CPG_SCHEMA.version,
        action: 'rebuilt',
      });
      expect(report.tiers).toEqual({ expected: tiers, found });
      expect(calls.filter((c) => c.kind === 'dropGraph')).toHaveLength(1);
      expect(report.indexesCreated).toEqual(ALL_INDEXES);
      expect(report.constraintsCreated).toEqual(BOTH_CONSTRAINTS);
      const drop = at(calls, (c) => c.kind === 'dropGraph');
      const meta = at(
        calls,
        (c) => c.kind === 'query' && c.cypher.startsWith('MERGE (m:META_DATA)'),
      );
      expect(drop < meta).toBe(true);
      expect(state.metaRows).toEqual([{ schema_version: CPG_SCHEMA.version, tiers }]);
      expect(metaReads(calls)).toHaveLength(1);
    },
  );

  it('the record is sorted, so the order a writer names its tiers in never rebuilds', async () => {
    const fresh = freshState();
    const created = fakeClient(fresh, { seededStatus: 'OPERATIONAL' });
    await bootstrapSchema(created.client, { sleep: created.sleep, tiers: ['x', 'cfg'] });
    expect(fresh.metaRows).toEqual([{ schema_version: CPG_SCHEMA.version, tiers: ['cfg', 'x'] }]);
    const again = fakeClient(bootstrappedState(CPG_SCHEMA.version, { tiers: ['cfg', 'x'] }));
    const report = await bootstrapSchema(again.client, { sleep: again.sleep, tiers: ['x', 'cfg'] });
    expect(report.schemaVersion.action).toBe('matched');
    expect(report.tiers).toEqual({ expected: ['cfg', 'x'], found: ['cfg', 'x'] });
  });

  // Post-implementation (L2d sabotage gap, bootstrap #3): the record and the writer's tiers are compared
  // as sorted sets (controller decision 256: rebuild when the sorted tiers differ), so a record holding
  // the writer's tiers in another order, one this bootstrap never writes since it sorts, still matches.
  it('a record holding the same tiers in another order matches: nothing dropped or written', async () => {
    const state = bootstrappedState(CPG_SCHEMA.version, { tiers: ['x', 'cfg'] });
    const { client, calls, sleep } = fakeClient(state);
    const report = await bootstrapSchema(client, { sleep, tiers: ['cfg', 'x'] });
    expect(report.schemaVersion.action).toBe('matched');
    expect(writes(calls)).toEqual([]);
    expect(calls.some((c) => c.kind === 'dropGraph')).toBe(false);
  });

  it('a version change still rebuilds when the tiers agree, and records the tiers', async () => {
    const state = bootstrappedState(CPG_SCHEMA.version - 1);
    const { client, calls, sleep } = fakeClient(state, { seededStatus: 'OPERATIONAL' });
    const report = await bootstrapSchema(client, { sleep });
    expect(report.schemaVersion.action).toBe('rebuilt');
    expect(report.tiers).toEqual({ expected: ['cfg'], found: ['cfg'] });
    expect(calls.filter((c) => c.kind === 'dropGraph')).toHaveLength(1);
    expect(state.metaRows).toEqual([{ schema_version: CPG_SCHEMA.version, tiers: ['cfg'] }]);
  });
});

describe('bootstrapSchema: statement discipline (C-STORE INV-17, INV-18)', () => {
  it('every read is roQuery and every statement carries timeoutMs (default 30000)', async () => {
    const { client, calls, sleep } = fakeClient(bootstrappedState(CPG_SCHEMA.version - 1), {
      operationalAfterReads: 1,
    });
    await bootstrapSchema(client, { sleep });
    const statements = calls.flatMap((c) =>
      c.kind === 'query' || c.kind === 'roQuery' ? [c] : [],
    );
    expect(statements.length).toBeGreaterThan(0);
    for (const s of statements) {
      expect(s.opts).toEqual({ timeoutMs: 30000 });
      const isRead =
        s.cypher.startsWith('CALL db.') || s.cypher.startsWith('MATCH (m:META_DATA) RETURN');
      expect([s.cypher, s.kind]).toEqual([s.cypher, isRead ? 'roQuery' : 'query']);
      expect(s.cypher).not.toMatch(/timeout=/i);
      expect(s.cypher).not.toContain('DELETE');
    }
  });

  it('passes opts.timeoutMs through on every statement', async () => {
    const state = bootstrappedState();
    state.metaRows = [];
    const { client, calls, sleep } = fakeClient(state);
    await bootstrapSchema(client, { sleep, timeoutMs: 1234 });
    const opts = calls.flatMap((c) => (c.kind === 'query' || c.kind === 'roQuery' ? [c.opts] : []));
    expect(opts.length).toBeGreaterThan(0);
    expect(opts.every((o) => o?.timeoutMs === 1234)).toBe(true);
  });
});

describe('bootstrapSchema: errors', () => {
  it("maps a client 'Query timed out' to StoreError TIMEOUT naming the graph", async () => {
    const { client, sleep } = fakeClient(freshState(), {
      failOn: { text: 'db.indexes', error: new Error('Query timed out') },
    });
    const error: unknown = await bootstrapSchema(client, { sleep }).catch((e: unknown) => e);
    expect(storeErrorCode(error)).toBe('TIMEOUT');
    expect(error).toMatchObject({ message: expect.stringContaining(GRAPH) });
  });

  it('maps any other client failure to StoreError BACKEND', async () => {
    const { client, sleep } = fakeClient(freshState(), {
      failOn: { text: 'CREATE INDEX', error: new Error('ERR something') },
    });
    const error: unknown = await bootstrapSchema(client, { sleep }).catch((e: unknown) => e);
    expect(storeErrorCode(error)).toBe('BACKEND');
  });
});

describe('readSchemaVersion', () => {
  it('returns META_DATA.schema_version through roQuery with the default timeout', async () => {
    const { client, calls } = fakeClient(bootstrappedState(7));
    expect(await readSchemaVersion(client)).toBe(7);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ kind: 'roQuery', opts: { timeoutMs: 30000 } });
  });

  it('returns undefined when there is no META_DATA node or its version is null', async () => {
    expect(await readSchemaVersion(fakeClient(freshState()).client)).toBeUndefined();
    const nulled = freshState();
    nulled.metaRows = [{ schema_version: null }];
    expect(await readSchemaVersion(fakeClient(nulled).client)).toBeUndefined();
  });

  it('passes a caller timeout and maps failures to StoreErrors', async () => {
    const { client, calls } = fakeClient(bootstrappedState());
    await readSchemaVersion(client, 50);
    expect(calls[0]).toMatchObject({ opts: { timeoutMs: 50 } });
    const failing = fakeClient(freshState(), {
      failOn: { text: 'META_DATA', error: new Error('Socket closed unexpectedly') },
    });
    const error: unknown = await readSchemaVersion(failing.client).catch((e: unknown) => e);
    expect(storeErrorCode(error)).toBe('CONNECTION_LOST');
  });
});
