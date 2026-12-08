// FalkorStore against the C-STORE GraphStore contract on the cpg-test harness (U5 gate: "C-STORE
// suites green: verifyGraphStoreContract against ... FalkorStore (integration, 6381 harness)").
// Every test ends with schema conformance (indexes and constraints required, after bootstrapSchema)
// and the graph invariants. The whole contract half skips, reporting skipped, when cpg-test is not
// up on 6381 or its nonce does not match (`bun run db:test:up` starts it). The harness-guard half
// below needs no FalkorDB and always runs; its expected values come from the U5.1.3 acceptance
// ("refuses a foreign instance three ways") and the brief (6381, cpg_test_, the instance nonce).

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { NodeLabel } from '@cpg/model';
import { nodeSpec } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import {
  assertHarnessPort,
  assertNonce,
  assertTestGraphKey,
  foreignGraphs,
  harnessAvailable,
  openTestGraph,
  probeReason,
  readRecordedNonce,
  type TestGraph,
  testGraphKey,
} from '../../test/support/falkordb';
import {
  contractFixtures as f,
  verifyGraphStoreContract,
} from '../../test/support/graph-store-contract';
import { assertGraphInvariants } from '../../test/support/invariants';
import { assertSchemaConformance } from '../../test/support/schema-conformance';
import type { AuditEntry, Properties, WriteOp } from '../contract';
import { storeErrorCode } from '../error';
import { bootstrapSchema } from './bootstrap';
import { createCypherPlanner } from './cypher';
import { createFalkorStore } from './falkor-store';
import type { FalkorGraphClient, FalkorStore, QueryOptions } from './types';

const available = harnessAvailable();

/** The columns of a replace-file's or delete-file's one row (controller decision 200). */
const STATEMENT_COLUMNS = [
  'outcome',
  'removedSymbolIds',
  'storedSeq',
  'sweepScaffoldEdges',
  'sweepScaffoldNodes',
  'written',
];
/** A reply statistics line that reports a write. */
const WROTE = /^\w+ (created|deleted|set|added|removed): [1-9]/;
/** A reply statistics line that reports a node, edge or label created or deleted. */
const CREATED_OR_DELETED = /^(Nodes|Relationships|Labels) (created|deleted|added|removed): [1-9]/;

describe('the integration harness refuses a foreign instance (no FalkorDB needed)', () => {
  // Sprint 89h (owner decision 268): the four harness ports, one per lane, and nothing else.
  it('dials the harness ports only: 6379 (the owner) and 6382 (cpg-dev) are refused', () => {
    expect(() => assertHarnessPort(6381)).not.toThrow();
    expect(() => assertHarnessPort(6379)).toThrow(
      'the harness only dials 6381, 6383, 6384 or 6385, not 6379',
    );
    expect(() => assertHarnessPort(6382)).toThrow(
      'the harness only dials 6381, 6383, 6384 or 6385, not 6382',
    );
  });

  it('opens only cpg_test_ keys, and names every other graph on the instance foreign', () => {
    expect(testGraphKey('FalkorStore: contract #1', 'abc')).toBe(
      'cpg_test_falkorstore_contract_1_abc',
    );
    expect(testGraphKey('!!!', 'x')).toBe('cpg_test_test_x');
    expect(() => assertTestGraphKey('cpg_test_x_1')).not.toThrow();
    expect(() => assertTestGraphKey('cpg')).toThrow('does not start with "cpg_test_"');
    expect(() => assertTestGraphKey('cpg_test_')).toThrow('does not start with "cpg_test_"');
    expect(foreignGraphs(['cpg_test_a', 'cpg', 'cpg_dev', 'cpg_test_b'])).toEqual([
      'cpg',
      'cpg_dev',
    ]);
  });

  it('requires the nonce db:test:up recorded, read back from the instance', () => {
    expect(() => assertNonce('n1', 'n1', 6381)).not.toThrow();
    expect(() => assertNonce('n1', 'n2', 6381)).toThrow('is NOT the instance db:test:up started');
    expect(() => assertNonce('n1', null, 6381)).toThrow('cpg:harness:instance is unset');
    expect(() => assertNonce(undefined, 'n1', 6381)).toThrow('no instance record');
    // No record under a directory that holds none.
    expect(readRecordedNonce('/nonexistent-cpg-root', 6381)).toBeUndefined();
    // ...and so the harness is not available there: answered without dialling anything. The empty
    // env keeps this answer when the CI falkordb job sets CPG_TEST_FALKORDB_REQUIRED.
    expect(harnessAvailable('/nonexistent-cpg-root', {})).toBe(false);
  });

  // Sprint 75 (controller decision 183a): the CI falkordb job sets CPG_TEST_FALKORDB_REQUIRED=1, so
  // a harness that is down fails its suites rather than skipping them. Only '1' means required.
  it('throws instead of answering false when CPG_TEST_FALKORDB_REQUIRED is 1', () => {
    const none = '/nonexistent-cpg-root';
    const required = { CPG_TEST_FALKORDB_REQUIRED: '1' };
    for (const value of ['0', '', 'true', 'yes']) {
      expect(harnessAvailable(none, { CPG_TEST_FALKORDB_REQUIRED: value })).toBe(false);
    }
    expect(harnessAvailable(none, { OTHER: '1' })).toBe(false);
    expect(() => harnessAvailable(none, required)).toThrow(
      'CPG_TEST_FALKORDB_REQUIRED=1 and cpg-test is not usable: no instance record at ' +
        'node_modules/.cache/cpg/falkordb-test.json.',
    );
    expect(() => harnessAvailable(none, required)).toThrow('bun run db:test:up');
    // A record whose nonce no instance holds: cpg-test down (nothing answers) or up (another nonce).
    const root = mkdtempSync(join(tmpdir(), 'cpg-harness-required-'));
    try {
      mkdirSync(join(root, 'node_modules/.cache/cpg'), { recursive: true });
      writeFileSync(
        join(root, 'node_modules/.cache/cpg/falkordb-test.json'),
        JSON.stringify({ nonce: 'not-any-instance-nonce', host: '127.0.0.1', port: 6381 }),
      );
      expect(readRecordedNonce(root, 6381)).toBe('not-any-instance-nonce');
      expect(harnessAvailable(root, {})).toBe(false);
      expect(() => harnessAvailable(root, required)).toThrow(
        /^CPG_TEST_FALKORDB_REQUIRED=1 and cpg-test is not usable: (nothing at 127\.0\.0\.1:6381 answered GET cpg:harness:instance|cpg:harness:instance at 127\.0\.0\.1:6381 is not the recorded nonce)\./,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
    // Two probes of at most 3 s each when a listener on 6381 stalls.
  }, 15_000);

  // Round two (review): the live case above accepts either answer, so the verdict on the probe's
  // result is pinned here without a port.
  it('reads the probe: a non-zero or killed child answered nothing; stdout must be the nonce', () => {
    const nothing = 'nothing at 127.0.0.1:6381 answered GET cpg:harness:instance';
    const other = 'cpg:harness:instance at 127.0.0.1:6381 is not the recorded nonce';
    expect([
      probeReason('n1', { status: 0, stdout: 'n1' }, 6381),
      probeReason('n1', { status: 1, stdout: '' }, 6381),
      probeReason('n1', { status: null, stdout: '' }, 6381),
      probeReason('n1', { status: 1, stdout: 'n1' }, 6381),
      probeReason('n1', { status: 0, stdout: 'n2' }, 6381),
      probeReason('n1', { status: 0, stdout: 'n1\n' }, 6381),
      probeReason('n1', { status: 0, stdout: '' }, 6381),
    ]).toEqual([undefined, nothing, nothing, nothing, other, other, other]);
  });

  // Round two (review): a record that is not cpg-test's is no record, refused before any dial.
  it.each([
    ['names 6379', JSON.stringify({ nonce: 'n1', host: '127.0.0.1', port: 6379 })],
    ['names another host', JSON.stringify({ nonce: 'n1', host: 'localhost', port: 6381 })],
    [
      'names the port as a string',
      JSON.stringify({ nonce: 'n1', host: '127.0.0.1', port: '6381' }),
    ],
    ['has an empty nonce', JSON.stringify({ nonce: '', host: '127.0.0.1', port: 6381 })],
    ['is not JSON', '{"nonce": "n1", '],
  ])('a record that %s is no record', (_what, body) => {
    const root = mkdtempSync(join(tmpdir(), 'cpg-harness-record-'));
    try {
      mkdirSync(join(root, 'node_modules/.cache/cpg'), { recursive: true });
      writeFileSync(join(root, 'node_modules/.cache/cpg/falkordb-test.json'), body);
      expect(readRecordedNonce(root, 6381)).toBeUndefined();
      expect(harnessAvailable(root, {})).toBe(false);
      expect(() => harnessAvailable(root, { CPG_TEST_FALKORDB_REQUIRED: '1' })).toThrow(
        'CPG_TEST_FALKORDB_REQUIRED=1 and cpg-test is not usable: no instance record at ' +
          'node_modules/.cache/cpg/falkordb-test.json.',
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

verifyGraphStoreContract(
  'FalkorStore',
  async () => {
    const graph = await openTestGraph('falkor-store contract');
    await bootstrapSchema(graph.client);
    const store = createFalkorStore({ client: graph.client });
    return {
      store,
      async readNode(label: NodeLabel, key: string): Promise<Properties | undefined> {
        const keyProp = nodeSpec(label)?.key[0] ?? 'id';
        const { data } = await graph.client.roQuery<{ p: Properties }>(
          `MATCH (n:\`${label}\`) WHERE n.\`${keyProp}\` = $key RETURN properties(n) AS p`,
          { key },
        );
        return data[0]?.p;
      },
      readAll: () => store.readAll(),
      // BMO-186 (INV-30): a FILE as a graph written before INV-30 holds it.
      async forgetBuild(path: string): Promise<void> {
        await graph.client.query('MATCH (f:FILE {path: $path}) SET f.extract_build = NULL', {
          path,
        });
      },
      async verify(): Promise<void> {
        await assertSchemaConformance(graph.client, { requireIndexes: true });
        await assertGraphInvariants(graph.client);
      },
      async teardown(): Promise<void> {
        // Drop while the client is open; FalkorStore.close() then closes the client.
        try {
          await graph.client.dropGraph();
        } finally {
          await store.close();
        }
      },
    };
  },
  { skip: !available },
);

// FalkorStore only: these seed the graph behind the store's back, as a graph written before the
// sweep existed (the skeleton's) can hold an orphan. Expected values from C-STORE INV-25 and
// MemoryStore's sweepOrphanSymbols, not from a run; decision 176c for the conformance rule.
describe.skipIf(!available)('FalkorStore on a seeded graph (INV-25, decision 176c)', () => {
  const HOLDER = '`0.py`/holder.';
  const ALONE = '`0.py`/alone.';
  const SEED_ORPHANS =
    "MATCH (s:SYMBOL {fqn: $target}) CREATE (:SYMBOL {fqn: $holder, language: 'python', " +
    "kind: 'variable'})-[:ALIAS_OF]->(s), (:SYMBOL {fqn: $alone, language: 'python', kind: 'variable'})";

  it('the sweep never removes a SYMBOL the write did not touch, and an untouched edge holds its target', async () => {
    const graph = await openTestGraph('falkor-store seeded sweep');
    const store = createFalkorStore({ client: graph.client });
    try {
      await bootstrapSchema(graph.client);
      await store.open();
      await store.write(f.TREE);
      await store.write(f.writeA(1));
      await graph.client.query(SEED_ORPHANS, { target: f.S_A, holder: HOLDER, alone: ALONE });
      // S_A keeps HOLDER's ALIAS_OF (an edge the write did not remove), so only S_F goes; HOLDER
      // and ALONE are no candidates.
      expect(await store.write(f.del('a.py', 2))).toMatchObject({
        applied: true,
        nodesDeleted: 3,
        removedSymbolIds: [f.S_F],
      });
      expect((await store.nodeKeys('SYMBOL')).toSorted()).toEqual([ALONE, HOLDER, f.S_A]);
      await graph.client.query('MATCH (s:SYMBOL) DELETE s');
      await assertSchemaConformance(graph.client, { requireIndexes: true });
      await assertGraphInvariants(graph.client);
    } finally {
      try {
        await graph.client.dropGraph();
      } finally {
        await store.close();
      }
    }
  });

  // Controller decision 200 (sprint 83): the planned statement decides its own outcome and always
  // answers ONE row naming it, the stored seq it read, and whether the write ran (written 1 or 0).
  it('the planned statement answers one row; not applied, it writes nothing, the sweep included (INV-13, INV-25, decision 200)', async () => {
    const graph = await openTestGraph('falkor-store stale statement');
    const store = createFalkorStore({ client: graph.client });
    try {
      await bootstrapSchema(graph.client);
      await store.open();
      await store.write(f.TREE);
      await store.write(f.writeA(2));
      const state = async (): Promise<{ graph: unknown; seqs: Record<string, number> }> => ({
        graph: await store.readAll(),
        seqs: Object.fromEntries((await store.fileStates()).map((s) => [s.file, s.seq])),
      });
      const before = await state();
      const C_MOD = 'file:pkg/c.py:MODULE:$root';
      // Sent alone, a stale write would orphan S_A and S_F; pkg/c.py has no FILE.
      const notApplied: readonly (readonly [WriteOp, string, number | null])[] = [
        [f.del('a.py', 2), 'stale-seq', 2],
        [
          f.replace('a.py', 2, f.REV_A2, [f.moduleRow(f.A_MOD, 'a.py', f.REV_A2, 'a')]),
          'stale-seq',
          2,
        ],
        [
          f.replace('pkg/c.py', 3, f.REV_A, [f.moduleRow(C_MOD, 'pkg/c.py', f.REV_A, 'c')]),
          'no-file',
          null,
        ],
      ];
      const planner = createCypherPlanner();
      for (const [op, outcome, storedSeq] of notApplied) {
        const [stmt] = planner.plan(op).statements;
        // oxlint-disable-next-line no-await-in-loop -- each statement runs on the graph the last left
        const reply = await graph.client.query<Record<string, unknown>>(
          stmt?.cypher ?? '',
          stmt?.params,
        );
        expect(reply.data).toHaveLength(1);
        const [row] = reply.data;
        expect(Object.keys(row ?? {}).toSorted()).toEqual(STATEMENT_COLUMNS);
        expect(row).toMatchObject({ outcome, storedSeq, written: 0 });
        expect(reply.meta.filter((line) => WROTE.test(line))).toEqual([]);
      }
      expect(await state()).toEqual(before);
      // revision-unchanged (decision 98): the stored seq advances, and nothing else is written.
      const [unchanged] = planner.plan(f.writeA(3)).statements;
      const reply = await graph.client.query(unchanged?.cypher ?? '', unchanged?.params);
      expect(reply.data).toEqual([
        expect.objectContaining({ outcome: 'revision-unchanged', storedSeq: 2, written: 0 }),
      ]);
      expect(reply.meta.filter((line) => CREATED_OR_DELETED.test(line))).toEqual([]);
      expect(await state()).toEqual({ graph: before.graph, seqs: { ...before.seqs, 'a.py': 3 } });
      expect(before.seqs['a.py']).toBe(2);
      await assertSchemaConformance(graph.client, { requireIndexes: true });
      await assertGraphInvariants(graph.client);
    } finally {
      try {
        await graph.client.dropGraph();
      } finally {
        await store.close();
      }
    }
  });

  // BMO-158 (controller decision 196): the check every integration test ends with refuses a
  // committed sweep scaffold, so a write that left its anchor behind fails the suite that made it.
  it('the graph invariants refuse a committed sweep anchor and an ALIAS_OF out of a non-SYMBOL', async () => {
    const graph = await openTestGraph('invariants sweep scaffold');
    const refusal = async (): Promise<string> =>
      assertGraphInvariants(graph.client).then(
        () => 'accepted',
        (error: unknown) => String(error),
      );
    const target = "(:SYMBOL {fqn: 't', language: 'python', kind: 'variable'})";
    try {
      // Round two (review 1.9): a bare anchor, with no edge, is refused on its own.
      await graph.client.query('CREATE ()');
      const bare = await refusal();
      expect(bare).toContain('1 node(s) with no label: a sweep anchor was committed');
      expect(bare).not.toContain('ALIAS_OF edge(s)');
      await graph.client.query('MATCH (n) DELETE n');
      await graph.client.query(`CREATE (_a)-[:ALIAS_OF]->${target}`);
      const both = await refusal();
      expect(both).toContain('1 node(s) with no label: a sweep anchor was committed');
      expect(both).toContain('1 ALIAS_OF edge(s) out of a node that is no SYMBOL');
      await graph.client.query('MATCH (n) DELETE n');
      await graph.client.query(`CREATE (:TAG {name: 'x'})-[:ALIAS_OF]->${target}`);
      const alias = await refusal();
      expect(alias).toContain('1 ALIAS_OF edge(s) out of a node that is no SYMBOL');
      expect(alias).not.toContain('with no label');
      await graph.client.query('MATCH (n) DELETE n');
      await graph.client.query(
        `CREATE (:SYMBOL {fqn: 's', language: 'python', kind: 'variable'})-[:ALIAS_OF]->${target}`,
      );
      // An ALIAS_OF between SYMBOLs is no scaffold; the orphan check alone names s.
      const orphan = await refusal();
      expect(orphan).not.toContain('ALIAS_OF edge(s)');
      expect(orphan).toContain('1 orphan SYMBOL(s): s');
    } finally {
      await graph.close();
    }
  });

  it('conformance asks a FILE for status and version once a replace-file wrote it, not before', async () => {
    const graph = await openTestGraph('falkor-store file conformance');
    try {
      // A FILE a delete-file reached before any replace-file: code_seq, no status, no version.
      await graph.client.query(
        "CREATE (:FILE {path: 'c.py', name: 'c.py', language: 'python', content_hash: 'h', " +
          "revision_id: 'h', code_seq: 1})",
      );
      await assertSchemaConformance(graph.client);
      await graph.client.query("MATCH (f:FILE {path: 'c.py'}) SET f.code_revision_id = 'h'");
      await expect(assertSchemaConformance(graph.client)).rejects.toThrow(
        /FILE: 1 live node\(s\) missing required property 'status'[\s\S]*'version'/,
      );
    } finally {
      await graph.close();
    }
  });
});

// FalkorStore only (sprint 72, controller decision 178d): a merge-filesystem whose rows pass
// filesystemChunkRows runs its removal paths in chunks, each path whole, before the adds. Expected
// values from MemoryStore's merge-filesystem (the contract suite's removal cases), not from a run.
const removalAudit = (store: { auditLog(): readonly AuditEntry[] }, since: number): unknown[] =>
  store
    .auditLog()
    .slice(since)
    .map((a) => [a.scope, a.nodesDeleted, a.calledBy]);

async function withChunkedStore(
  name: string,
  chunk: number,
  body: (store: FalkorStore, graph: TestGraph) => Promise<void>,
): Promise<void> {
  const graph = await openTestGraph(name);
  const planner = createCypherPlanner({ filesystemChunkRows: chunk });
  const store = createFalkorStore({ client: graph.client, planner });
  try {
    await bootstrapSchema(graph.client);
    await store.open();
    await store.write(f.TREE);
    await store.write(f.writeA(1));
    await store.write(f.writeB(1));
    await body(store, graph);
    await assertSchemaConformance(graph.client, { requireIndexes: true });
    await assertGraphInvariants(graph.client);
  } finally {
    try {
      await graph.client.dropGraph();
    } finally {
      await store.close();
    }
  }
}

describe.skipIf(!available)(
  'FalkorStore: chunked merge-filesystem removals (decision 178d)',
  () => {
    it('over the chunk size: the same removals, counts and audit entries as one statement', async () => {
      await withChunkedStore('falkor-store chunked removals', 2, async (store, graph) => {
        const audited = store.auditLog().length;
        // Five rows (three removals, a FILE, a link) at two a chunk: removals [pkg, a.py] and
        // [pkg/b.py], then the FILE, then the link. Round two (review): the second chunk's path
        // went with the first chunk's subtree, so it takes nothing.
        const receipt = await store.write(
          f.mergeFs({
            removals: [f.wp('pkg'), f.wp('a.py'), f.wp('pkg/b.py')],
            files: [f.fsFile('a.py', f.REV_A2)],
            links: [f.link('.', 'FILE', 'a.py')],
          }),
        );
        expect(receipt).toMatchObject({ applied: true, statementCount: 4, nodesDeleted: 3 });
        expect(removalAudit(store, audited)).toEqual([
          [{ kind: 'subtree', directory: 'pkg' }, 2, 'merge-filesystem'],
          [{ kind: 'file', file: 'a.py' }, 1, 'merge-filesystem'],
          [{ kind: 'file', file: 'pkg/b.py' }, 0, 'merge-filesystem'],
        ]);
        expect((await store.nodeKeys('FILE')).toSorted()).toEqual(['a.py']);
        expect((await store.nodeKeys('DIRECTORY')).toSorted()).toEqual(['.']);
        const { data } = await graph.client.roQuery<{ p: Properties }>(
          "MATCH (n:FILE {path: 'a.py'}) RETURN properties(n) AS p",
        );
        expect(data.map((row) => row.p)).toEqual([f.fsFile('a.py', f.REV_A2).properties]);
      });
    });

    it('a later chunk that fails leaves the removal statements before it applied and audited', async () => {
      await withChunkedStore('falkor-store chunked removal failure', 1, async (store) => {
        const audited = store.auditLog().length;
        // Statements [pkg], [a.py], then the link, whose source went with pkg: dangling.
        const op = f.mergeFs({
          removals: [f.wp('pkg'), f.wp('a.py')],
          links: [f.link('pkg', 'FILE', 'pkg/b.py')],
        });
        const code = await store.write(op).then(
          () => 'resolved',
          (error: unknown) => storeErrorCode(error),
        );
        expect(code).toBe('WRITE_SHAPE_VIOLATION');
        expect(removalAudit(store, audited)).toEqual([
          [{ kind: 'subtree', directory: 'pkg' }, 2, 'merge-filesystem'],
          [{ kind: 'file', file: 'a.py' }, 1, 'merge-filesystem'],
        ]);
        expect(await store.nodeKeys('FILE')).toEqual([]);
        expect(await store.nodeKeys('DIRECTORY')).toEqual(['.']);
      });
    });
  },
);

// FalkorStore only (controller decision 198a): readAll's order rule and its paging on a real graph.
// Expected values from the rule (nodes by id then type, edges by source, type, target, code-unit
// order) and from the contract's own readAll cases (the content); the window size changes nothing.
const units = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const nodeOrder = (a: { id: string; type: string }, b: { id: string; type: string }): number =>
  units(a.id, b.id) || units(a.type, b.type);
const edgeOrder = (
  a: { source: string; type?: string; target: string },
  b: { source: string; type?: string; target: string },
): number =>
  units(a.source, b.source) || units(a.type ?? '', b.type ?? '') || units(a.target, b.target);

/** `client` that records the name of every method FalkorStore calls on it, in order. */
function counting(client: FalkorGraphClient): { client: FalkorGraphClient; sent: string[] } {
  const sent: string[] = [];
  return {
    sent,
    client: {
      graphName: client.graphName,
      query<T>(cypher: string, params?: Readonly<Record<string, unknown>>, opts?: QueryOptions) {
        sent.push('query');
        return client.query<T>(cypher, params, opts);
      },
      roQuery<T>(cypher: string, params?: Readonly<Record<string, unknown>>, opts?: QueryOptions) {
        sent.push('roQuery');
        return client.roQuery<T>(cypher, params, opts);
      },
      raw<T>(args: readonly string[]) {
        sent.push('raw');
        return client.raw<T>(args);
      },
      listGraphs() {
        sent.push('listGraphs');
        return client.listGraphs();
      },
      dropGraph() {
        sent.push('dropGraph');
        return client.dropGraph();
      },
      close: () => client.close(),
    },
  };
}

// Controller decision 200 (sprint 83; U5.1.2, BMO-67): a replace-file and a delete-file are each
// ONE command to FalkorDB, whatever the outcome: counted at the client seam, never timed. Each
// outcome is the one the contract suite gives both stores (C-STORE; MemoryStore the reference).
describe.skipIf(!available)('FalkorStore: one round trip per file op (decision 200)', () => {
  it('replace-file and delete-file each send exactly one query, in every outcome', async () => {
    const graph = await openTestGraph('falkor-store round trips');
    const { client, sent } = counting(graph.client);
    const store = createFalkorStore({ client });
    try {
      await bootstrapSchema(graph.client);
      await store.open();
      await store.write(f.TREE);
      // A file-owned row naming another file: the planner refuses the op (OWNERSHIP_VIOLATION).
      const stray = f.methodRow('file:pkg/b.py:METHOD:stray', 'a.py', f.REV_B, 'stray');
      const strayC = f.methodRow('file:pkg/c.py:METHOD:stray', 'a.py', f.REV_B, 'stray');
      const cModule = f.moduleRow('file:pkg/c.py:MODULE:$root', 'pkg/c.py', f.REV_A, 'c');
      const steps: readonly (readonly [string, WriteOp, string])[] = [
        ['a first replace-file', f.writeA(1), 'applied'],
        ['b.py with its resolve output', f.resolvedB(2), 'applied'],
        ['the same revision and output', f.resolvedB(3), 'revision-unchanged'],
        ['the same revision, an edge dropped', f.resolvedB(4, f.CARRIER, [f.CALLS_F]), 'applied'],
        ['a stale replace-file', f.resolvedB(4), 'stale-seq'],
        ['no FILE', f.replace('pkg/c.py', 1, f.REV_A, [cModule]), 'WRITE_SHAPE_VIOLATION'],
        ['refused, stale', f.resolvedB(4, f.CARRIER, [f.CALLS_F], [stray]), 'stale-seq'],
        [
          'refused, revision and output unchanged',
          f.resolvedB(5, f.CARRIER, [f.CALLS_F], [stray]),
          'revision-unchanged',
        ],
        ['refused, no FILE', f.replace('pkg/c.py', 1, f.REV_A, [strayC]), 'WRITE_SHAPE_VIOLATION'],
        ['refused, would apply', f.resolvedB(6, f.CARRIER, [], [stray]), 'OWNERSHIP_VIOLATION'],
        ['a stale delete-file', f.del('a.py', 1), 'stale-seq'],
        ['a delete-file', f.del('a.py', 2), 'applied'],
        ['a delete-file with no FILE', f.del('pkg/c.py', 1), 'applied'],
      ];
      const seen: unknown[] = [];
      for (const [name, op] of steps) {
        sent.length = 0;
        // oxlint-disable-next-line no-await-in-loop -- each write runs on the graph the last left
        const outcome = await store.write(op).then(
          (receipt) => (receipt.applied ? 'applied' : receipt.notApplied?.reason),
          (error: unknown) => storeErrorCode(error),
        );
        seen.push([name, outcome, [...sent]]);
      }
      expect(seen).toEqual(steps.map(([name, , outcome]) => [name, outcome, ['query']]));
      await assertSchemaConformance(graph.client, { requireIndexes: true });
      await assertGraphInvariants(graph.client);
    } finally {
      try {
        await graph.client.dropGraph();
      } finally {
        await store.close();
      }
    }
  });

  // The planner refuses an edge to a label outside the schema (STRUCTURAL_TOKEN_REJECTED, L-09),
  // so the outcome statement compares it on FalkorDB: it keys nothing there, and is no error of
  // its own. MemoryStore names that refusal otherwise (a dangling edge), so this is FalkorStore's.
  it('an edge to a label outside the schema: the outcome statement compares it, then the refusal', async () => {
    const graph = await openTestGraph('falkor-store outcome unknown label');
    const { client, sent } = counting(graph.client);
    const store = createFalkorStore({ client });
    try {
      await bootstrapSchema(graph.client);
      await store.open();
      await store.write(f.TREE);
      await store.write(f.writeA(1));
      expect((await store.write(f.resolvedB(2))).applied).toBe(true);
      const nope = { ...f.CALLS_F, toLabel: outsideSchema('NOPE'), toKey: f.S_A };
      const resolve = [f.CALLS_F, f.IMPORTS_F, nope];
      sent.length = 0;
      const stale = await store.write(f.resolvedB(2, f.CARRIER, resolve));
      const refused = await store.write(f.resolvedB(3, f.CARRIER, resolve)).then(
        () => 'no throw',
        (error: unknown) => storeErrorCode(error),
      );
      expect([stale.notApplied, refused, sent]).toEqual([
        { reason: 'stale-seq', current: 2 },
        'STRUCTURAL_TOKEN_REJECTED',
        ['query', 'query'],
      ]);
      expect((await store.fileStates()).find((s) => s.file === 'pkg/b.py')?.seq).toBe(2);
    } finally {
      try {
        await graph.client.dropGraph();
      } finally {
        await store.close();
      }
    }
  });

  // C-STORE decision 200's reading: two stored edges of one (source, type, target), which only a
  // corrupt graph holds, are a difference where MemoryStore would merge them; so the write runs,
  // and leaves the edge once (CALLS is delete-create).
  it('a stored resolve triple held twice is a difference: the write applies and leaves it once', async () => {
    const graph = await openTestGraph('falkor-store outcome duplicate triple');
    const { client, sent } = counting(graph.client);
    const store = createFalkorStore({ client });
    try {
      await bootstrapSchema(graph.client);
      await store.open();
      await store.write(f.TREE);
      await store.write(f.writeA(1));
      expect((await store.write(f.resolvedB(2))).applied).toBe(true);
      await graph.client.query(
        'MATCH (c:CPG {id: $from}), (s:SYMBOL {fqn: $to}) CREATE (c)-[:CALLS {status: $status}]->(s)',
        { from: f.B_CALL, to: f.S_F, status: 'resolved' },
      );
      sent.length = 0;
      expect(await store.write(f.resolvedB(3))).toMatchObject({ applied: true });
      expect(sent).toEqual(['query']);
      const { edges } = await store.readFile(f.wp('pkg/b.py'));
      const calls = edges.filter((edge) => edge.type === 'CALLS');
      expect(calls.map((edge) => [edge.fromKey, edge.toKey, edge.properties])).toEqual([
        [f.B_CALL, f.S_F, { status: 'resolved' }],
      ]);
      await assertSchemaConformance(graph.client, { requireIndexes: true });
      await assertGraphInvariants(graph.client);
    } finally {
      try {
        await graph.client.dropGraph();
      } finally {
        await store.close();
      }
    }
  });
});

/** `label` as a NodeLabel the schema does not have, on purpose. */
function outsideSchema(label: string): NodeLabel {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the one sanctioned cast in this file.
  return label as NodeLabel;
}

describe.skipIf(!available)('FalkorStore.readAll on cpg-test (decision 198a)', () => {
  it('reads in the order rule, and every window size reads the same payload, gaps included', async () => {
    const graph = await openTestGraph('falkor-store readAll');
    try {
      await bootstrapSchema(graph.client);
      // Both stores share the client; graph.close() drops the key and closes it once.
      const whole = createFalkorStore({ client: graph.client });
      const paged = createFalkorStore({ client: graph.client, readPageSize: 2 });
      await whole.open();
      await paged.open();
      await whole.write(f.TREE);
      await whole.write(f.writeA(1));
      await whole.write(f.writeB(1));
      const payload = await whole.readAll();
      expect(payload.nodes).toHaveLength(11);
      expect(payload.edges).toHaveLength(11);
      expect(payload.nodes).toStrictEqual(payload.nodes.toSorted(nodeOrder));
      expect(payload.edges).toStrictEqual(payload.edges.toSorted(edgeOrder));
      expect(await paged.readAll()).toStrictEqual(payload);
      // The delete frees internal ids inside the range (the unit test pins an empty window).
      await whole.write(f.del('a.py', 2));
      const after = await whole.readAll();
      expect(after.nodes).toHaveLength(8);
      expect(await paged.readAll()).toStrictEqual(after);
    } finally {
      await graph.close();
    }
  });
});
