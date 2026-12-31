// META_DATA.write_seq, the graph-wide write counter (sprint 89e; C-STORE INV-28; controller
// decisions 284, 285), against a real FalkorDB (the harness port CPG_TEST_FALKORDB_PORT picks).
// Expected values are written from INV-28, never from running code:
// - 0 when bootstrap creates the graph; every write statement the store applies advances it by
//   exactly 1 inside that statement; a statement that is rolled back or times out moves nothing;
// - a statement that knows it wrote nothing does not advance: a replace-file or delete-file
//   answered stale-seq or no FILE, a mark-stale that marks no FILE, a removal that removes nothing,
//   an op that sends no statement; a replace-file answered revision-unchanged writes the FILE's
//   code_seq, so it advances;
// - the unit is the statement: a merge-filesystem advances once per chunk statement;
// - a merge-singleton advances, and refuses a write_seq key (no caller sets or rewinds the counter);
// - reads never move it; a rebuild carries the old value + 1 across the drop (it never goes back);
//   a bootstrap of a current graph leaves it.
// Every statement is also checked against FalkorDB's own statistics (write-seq-audit.ts).
import { describe, expect, it, onTestFinished } from 'vitest';
import { harnessAvailable, openTestGraph } from '../../test/support/falkordb';
import { contractFixtures as f } from '../../test/support/graph-store-contract';
import {
  auditWriteSeq,
  inv28Breaches,
  type WriteSeqAudit,
} from '../../test/support/write-seq-audit';
import type { WriteOp, WritePlanner } from '../contract';
import { storeErrorCode } from '../error';
import { bootstrapSchema } from './bootstrap';
import { createCypherPlanner } from './cypher';
import { createFalkorStore } from './falkor-store';
import type { FalkorGraphClient, FalkorStore } from './types';

const available = harnessAvailable();

/** Enough METHOD rows that the statement cannot finish in 1 ms (the torn-batch test's size). */
const SLOW_METHODS = 1500;

interface Fixture {
  readonly raw: FalkorGraphClient;
  readonly audit: WriteSeqAudit;
  readonly store: FalkorStore;
  /** write(op) with the audit tagged by the op kind. */
  write(op: WriteOp): ReturnType<FalkorStore['write']>;
  seq(): Promise<number | undefined>;
  /** While set, every planned statement carries TIMEOUT 1 (fault injection). */
  tear(on: boolean): void;
}

async function fixture(
  label: string,
  options: { readonly chunkRows?: number; readonly bootstrap?: boolean } = {},
): Promise<Fixture> {
  const graph = await openTestGraph(label);
  onTestFinished(() => graph.close());
  if (options.bootstrap ?? true) await bootstrapSchema(graph.client);
  const audit = auditWriteSeq(graph.client);
  let tearing = false;
  const base = createCypherPlanner({
    timeoutMs: 5000,
    ...(options.chunkRows === undefined ? {} : { filesystemChunkRows: options.chunkRows }),
  });
  const planner: WritePlanner = {
    plan(op) {
      const plan = base.plan(op);
      return tearing
        ? { ...plan, statements: plan.statements.map((s) => ({ ...s, timeoutMs: 1 })) }
        : plan;
    },
    planOverlay: (batch) => base.planOverlay(batch),
    planScopeDelete: (scope) => base.planScopeDelete(scope),
    allowedLabels: base.allowedLabels,
    allowedEdgeTypes: base.allowedEdgeTypes,
  };
  // The test graph owns the connection: the store's close leaves it for graph.close to drop.
  const store = createFalkorStore({
    client: { ...audit.client, close: () => Promise.resolve() },
    planner,
  });
  await store.open();
  onTestFinished(() => store.close());
  return {
    raw: graph.client,
    audit,
    store,
    write(op) {
      audit.tag(op.kind);
      return store.write(op);
    },
    seq: () => audit.seq(),
    tear(on) {
      tearing = on;
    },
  };
}

/** The counter's movement across `run`. */
async function deltaOf(fx: Fixture, run: () => Promise<unknown>): Promise<number> {
  const before = await fx.seq();
  await run();
  const after = await fx.seq();
  if (before === undefined || after === undefined) throw new Error('no write_seq on META_DATA');
  return after - before;
}

/** A merge-filesystem that removes one path and adds nothing. */
const removal = (path: string): WriteOp => ({
  kind: 'merge-filesystem',
  directories: [],
  files: [],
  links: [],
  moves: [],
  removals: [f.wp(path)],
});

const markStale = (seq: number, file: string): WriteOp => ({
  kind: 'mark-stale',
  seq,
  files: [{ file: f.wp(file), stale_reason: 'cascade-budget' }],
});

describe.skipIf(!available)('META_DATA.write_seq: every write path (C-STORE INV-28)', () => {
  it('bootstrap creates the graph with write_seq 0', async () => {
    const fx = await fixture('write seq fresh');
    expect(await fx.seq()).toBe(0);
  });

  it('replace-file: applied +1; stale-seq 0; revision-unchanged +1 (it writes code_seq)', async () => {
    const fx = await fixture('write seq replace');
    await fx.write(f.TREE);
    expect(await deltaOf(fx, () => fx.write(f.writeA(5)))).toBe(1);
    const stale = await deltaOf(fx, async () => {
      expect((await fx.write(f.writeA(3))).notApplied).toEqual({ reason: 'stale-seq', current: 5 });
    });
    expect(stale).toBe(0);
    const same = await deltaOf(fx, async () => {
      expect((await fx.write(f.writeA(6))).notApplied?.reason).toBe('revision-unchanged');
    });
    expect(same).toBe(1);
    expect(inv28Breaches(fx.audit.log)).toEqual([]);
  });

  it('replace-file of a path with no FILE: refused, and write_seq does not move', async () => {
    const fx = await fixture('write seq no file');
    const delta = await deltaOf(fx, async () => {
      const error = await fx.write(f.writeA(1)).then(
        () => undefined,
        (caught: unknown) => caught,
      );
      expect(storeErrorCode(error)).toBe('WRITE_SHAPE_VIOLATION');
    });
    expect(delta).toBe(0);
    expect(inv28Breaches(fx.audit.log)).toEqual([]);
  });

  it('the resolve edge write: a same-revision replace-file whose resolve edges changed is +1', async () => {
    const fx = await fixture('write seq resolve');
    await fx.write(f.TREE);
    await fx.write(f.writeA(1));
    expect((await fx.write(f.resolvedB(1, f.CARRIER, [f.CALLS_F]))).applied).toBe(true);
    // b.py again at the same revision; only its resolve output differs (decision 138): applied.
    const delta = await deltaOf(fx, async () => {
      expect((await fx.write(f.resolvedB(2, f.CARRIER, [f.CALLS_F, f.IMPORTS_F]))).applied).toBe(
        true,
      );
    });
    expect(delta).toBe(1);
    // The same resolve output once more: revision-unchanged, which still writes code_seq.
    const again = await deltaOf(fx, async () => {
      expect(
        (await fx.write(f.resolvedB(3, f.CARRIER, [f.CALLS_F, f.IMPORTS_F]))).notApplied?.reason,
      ).toBe('revision-unchanged');
    });
    expect(again).toBe(1);
    expect(inv28Breaches(fx.audit.log)).toEqual([]);
  });

  it('delete-file with its orphan sweep: +1 in the one statement; stale-seq 0', async () => {
    const fx = await fixture('write seq delete');
    await fx.write(f.TREE);
    await fx.write(f.writeA(4));
    const stale = await deltaOf(fx, async () => {
      expect((await fx.write(f.del('a.py', 2))).notApplied?.reason).toBe('stale-seq');
    });
    expect(stale).toBe(0);
    const statementsBefore = fx.audit.log.length;
    const delta = await deltaOf(fx, async () => {
      const receipt = await fx.write(f.del('a.py', 5));
      expect(receipt.applied).toBe(true);
      // The sweep ran in this statement: a.py's SYMBOLs were reached only from a.py.
      expect(receipt.removedSymbolIds?.length ?? 0).toBeGreaterThan(0);
    });
    expect(delta).toBe(1);
    expect(fx.audit.log.length - statementsBefore).toBe(1);
    expect(inv28Breaches(fx.audit.log)).toEqual([]);
  });

  // Round two (review): a delete-file is never answered no FILE. A merge-filesystem removal takes the
  // FILE alone; the file's code nodes stay until its delete-file, which applies and advances.
  it('delete-file of a path whose FILE a removal took: applied, +1, and its code nodes go', async () => {
    const fx = await fixture('write seq delete no file');
    await fx.write(f.TREE);
    await fx.write(f.writeA(1));
    await fx.write(removal('a.py'));
    const owned = async (): Promise<unknown> =>
      (await fx.raw.roQuery<{ n: number }>("MATCH (n:CPG {file: 'a.py'}) RETURN count(n) AS n"))
        .data;
    expect(await owned()).not.toEqual([{ n: 0 }]);
    const delta = await deltaOf(fx, async () => {
      expect((await fx.write(f.del('a.py', 2))).applied).toBe(true);
    });
    expect(delta).toBe(1);
    expect(await owned()).toEqual([{ n: 0 }]);
    expect(inv28Breaches(fx.audit.log)).toEqual([]);
  });

  it('delete-file of a path the graph never held: applied, and +1 (the conservative advance)', async () => {
    const fx = await fixture('write seq delete nothing');
    await fx.write(f.TREE);
    const delta = await deltaOf(fx, async () => {
      expect((await fx.write(f.del('never.py', 1))).applied).toBe(true);
    });
    expect(delta).toBe(1);
  });

  it('merge-filesystem: +1 per chunk statement; an empty op sends nothing and moves nothing', async () => {
    const fx = await fixture('write seq fs', { chunkRows: 2 });
    const statementsBefore = fx.audit.log.length;
    const delta = await deltaOf(fx, () => fx.write(f.TREE));
    const sent = fx.audit.log.length - statementsBefore;
    // TREE: 2 directories, 2 files, 3 links at 2 rows a chunk: 1 + 1 + 2 statements.
    expect(sent).toBe(4);
    expect(delta).toBe(sent);
    const empty: WriteOp = {
      kind: 'merge-filesystem',
      directories: [],
      files: [],
      links: [],
      moves: [],
      removals: [],
    };
    expect(await deltaOf(fx, () => fx.write(empty))).toBe(0);
    expect(inv28Breaches(fx.audit.log)).toEqual([]);
  });

  it('merge-filesystem removals: +1 when a chunk removes an entry, 0 when it removes none', async () => {
    const fx = await fixture('write seq removals');
    await fx.write(f.TREE);
    expect(await deltaOf(fx, () => fx.write(removal('gone.py')))).toBe(0);
    expect(await deltaOf(fx, () => fx.write(removal('pkg')))).toBe(1);
    expect(inv28Breaches(fx.audit.log)).toEqual([]);
  });

  // Post (sabotage): a composed statement whose only adds are links still writes when its removal
  // finds nothing; it advances because it adds (INV-28: the removal tail's condition is true).
  it('merge-filesystem: a removal of nothing beside a new HAS_ENTRY link is +1, and the edge is there', async () => {
    const fx = await fixture('write seq fs links only');
    await fx.write(f.TREE);
    const relink: WriteOp = {
      kind: 'merge-filesystem',
      directories: [],
      files: [],
      links: [
        {
          type: 'HAS_ENTRY',
          fromLabel: 'DIRECTORY',
          fromKey: 'pkg',
          toLabel: 'FILE',
          toKey: 'a.py',
          properties: {},
        },
      ],
      moves: [],
      removals: [f.wp('gone.py')],
    };
    expect(await deltaOf(fx, () => fx.write(relink))).toBe(1);
    const edges = (
      await fx.raw.roQuery<{ n: number }>(
        "MATCH (:DIRECTORY {path: 'pkg'})-[:HAS_ENTRY]->(:FILE {path: 'a.py'}) RETURN count(*) AS n",
      )
    ).data;
    expect(edges).toEqual([{ n: 1 }]);
    expect(inv28Breaches(fx.audit.log)).toEqual([]);
  });

  it('mark-stale: +1 when it marks a FILE, 0 when it marks none', async () => {
    const fx = await fixture('write seq stale');
    await fx.write(f.TREE);
    await fx.write(f.writeA(1));
    // pkg/b.py has no code tier record: nothing to mark.
    expect(await deltaOf(fx, () => fx.write(markStale(9, 'pkg/b.py')))).toBe(0);
    expect(await deltaOf(fx, () => fx.write(markStale(9, 'a.py')))).toBe(1);
    expect(inv28Breaches(fx.audit.log)).toEqual([]);
  });

  it('merge-singleton: +1; a write_seq key is refused before anything is sent', async () => {
    const fx = await fixture('write seq singleton');
    expect(
      await deltaOf(fx, () => fx.write({ kind: 'merge-singleton', metadata: { overlays: ['x'] } })),
    ).toBe(1);
    const sent = fx.audit.log.length;
    for (const value of [0, -1, 1_000_000]) {
      const error = await fx
        .write({ kind: 'merge-singleton', metadata: { write_seq: value } })
        .then(
          () => undefined,
          (caught: unknown) => caught,
        );
      expect(storeErrorCode(error)).toBe('WRITE_SHAPE_VIOLATION');
    }
    expect(fx.audit.log.length).toBe(sent);
    expect(await fx.seq()).toBe(1);
  });

  // Sprint 15D: the index that finishes a graph writes to the graph it began on, or to none.
  it('merge-singleton with createdAt: +1 on the META_DATA that bears it; on any other nothing changes', async () => {
    const fx = await fixture('write seq singleton of');
    const mark = async () =>
      (
        await fx.raw.roQuery<{ at: unknown; half: unknown }>(
          'MATCH (m:META_DATA) RETURN m.created_at AS at, m.unfinished AS half',
        )
      ).data;
    const [{ at, half } = { at: undefined, half: undefined }] = await mark();
    expect([typeof at, half]).toEqual(['string', true]);
    const op = { kind: 'merge-singleton', metadata: { unfinished: false } } as const;
    const before = await fx.seq();
    const other = await fx.write({ ...op, createdAt: `${String(at)}0` });
    expect(other).toMatchObject({ applied: false, notApplied: { reason: 'other-graph' } });
    expect([await mark(), await fx.seq()]).toEqual([[{ at, half: true }], before]);
    const own = await deltaOf(fx, async () => {
      expect((await fx.write({ ...op, createdAt: String(at) })).applied).toBe(true);
    });
    expect([await mark(), own]).toEqual([[{ at, half: false }], 1]);
  });

  it('a refused op moves nothing: a whole-graph delete without the token', async () => {
    const fx = await fixture('write seq refused');
    await fx.write(f.TREE);
    const before = await fx.seq();
    expect(before).toBeTypeOf('number');
    const error = await fx
      .write({
        kind: 'merge-filesystem',
        directories: [],
        files: [],
        links: [],
        moves: [],
        removals: [f.wp('.')],
      })
      .then(
        () => undefined,
        (caught: unknown) => caught,
      );
    expect(storeErrorCode(error)).toBe('UNSAFE_DELETE_REFUSED');
    expect(await fx.seq()).toBe(before);
  });

  it('a statement that times out is rolled back with its advance: replace-file and delete-file', async () => {
    const fx = await fixture('write seq torn');
    await fx.write(f.TREE);
    await fx.write(f.writeA(1));
    const methods = Array.from({ length: SLOW_METHODS }, (_, i) =>
      f.methodRow(`file:a.py:METHOD:m${i}`, 'a.py', f.REV_A2, `m${i}`),
    );
    const slow = f.replace(
      'a.py',
      2,
      f.REV_A2,
      [f.moduleRow(f.A_MOD, 'a.py', f.REV_A2, 'a'), ...methods],
      methods.map((m) => f.edge('DECLARES', f.MOD(f.A_MOD), f.METHOD(m.key))),
    );
    const before = await fx.seq();
    fx.tear(true);
    const error = await fx.write(slow).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    fx.tear(false);
    expect(storeErrorCode(error)).toBe('TIMEOUT');
    expect(await fx.seq()).toBe(before);
    // The slow file applied, then its delete cut off inside the statement.
    expect((await fx.write(slow)).applied).toBe(true);
    const mid = await fx.seq();
    fx.tear(true);
    const deleteError = await fx.write(f.del('a.py', 3)).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    fx.tear(false);
    expect(storeErrorCode(deleteError)).toBe('TIMEOUT');
    expect(await fx.seq()).toBe(mid);
    expect(inv28Breaches(fx.audit.log)).toEqual([]);
  });

  it('reads never move it', async () => {
    const fx = await fixture('write seq reads');
    await fx.write(f.TREE);
    await fx.write(f.writeA(1));
    const delta = await deltaOf(fx, async () => {
      await fx.store.fileStates();
      await fx.store.nodeKeys('SYMBOL');
      await fx.store.stats();
      await fx.store.readFile(f.wp('a.py'));
      await fx.store.staleNodes();
      await fx.store.read('MATCH (n) RETURN count(n) AS n');
    });
    expect(delta).toBe(0);
  });

  it('every applied write of a mixed sequence keeps INV-28, statement by statement', async () => {
    const fx = await fixture('write seq mixed', { chunkRows: 3 });
    const before = await fx.seq();
    const ops: WriteOp[] = [
      f.TREE,
      f.writeA(1),
      f.writeB(1),
      f.writeA(2, f.REV_A2),
      f.writeA(2, f.REV_A2),
      markStale(7, 'a.py'),
      f.del('pkg/b.py', 4),
      f.del('pkg/b.py', 4),
      f.TREE,
    ];
    for (const op of ops) await fx.write(op);
    const after = await fx.seq();
    const advanced = fx.audit.log.reduce(
      (sum, s) => sum + (Number.isNaN(s.delta) ? 0 : s.delta),
      0,
    );
    expect(after === undefined || before === undefined ? Number.NaN : after - before).toBe(
      advanced,
    );
    expect(fx.audit.log.filter((s) => s.wroteOther).length).toBeGreaterThan(0);
    expect(inv28Breaches(fx.audit.log)).toEqual([]);
  });
});

/** Every META_DATA's write_seq, as rows. */
async function metaRows(fx: Fixture): Promise<unknown> {
  return (await fx.raw.roQuery('MATCH (m:META_DATA) RETURN m.write_seq AS s')).data;
}

// Round two (review): a graph no bootstrap made has no META_DATA. Every write applies as it would and
// creates none; a merge-singleton, the singleton's own write, creates it with write_seq 1.
describe.skipIf(!available)(
  'META_DATA.write_seq on a graph with no META_DATA (C-STORE INV-28)',
  () => {
    it('every write path applies and creates no META_DATA', async () => {
      const fx = await fixture('write seq no meta', { bootstrap: false });
      await fx.write(f.TREE);
      expect((await fx.write(f.writeA(1))).applied).toBe(true);
      expect((await fx.write(f.writeA(2))).notApplied?.reason).toBe('revision-unchanged');
      expect((await fx.write(markStale(9, 'a.py'))).nodesWritten).toBe(1);
      expect((await fx.write(f.writeB(1))).applied).toBe(true);
      expect((await fx.write(f.del('pkg/b.py', 2))).applied).toBe(true);
      await fx.write(removal('pkg'));
      expect(await metaRows(fx)).toEqual([]);
    });

    it('a merge-singleton with createdAt creates none', async () => {
      const fx = await fixture('write seq no meta singleton of', { bootstrap: false });
      const op = { kind: 'merge-singleton', metadata: { unfinished: false } } as const;
      expect((await fx.write({ ...op, createdAt: 't' })).applied).toBe(false);
      expect(await metaRows(fx)).toEqual([]);
    });

    it('a merge-singleton creates the singleton, its write_seq 1', async () => {
      const fx = await fixture('write seq no meta singleton', { bootstrap: false });
      await fx.write({ kind: 'merge-singleton', metadata: { overlays: [] } });
      expect(await metaRows(fx)).toEqual([{ s: 1 }]);
    });
  },
);

describe.skipIf(!available)('META_DATA.write_seq across bootstrap (C-STORE INV-28)', () => {
  it('a bootstrap of a current graph leaves it', async () => {
    const fx = await fixture('write seq matched');
    await fx.write(f.TREE);
    const before = await fx.seq();
    expect(before).toBeTypeOf('number');
    expect((await bootstrapSchema(fx.raw)).schemaVersion.action).toBe('matched');
    expect(await fx.seq()).toBe(before);
  });

  it('a rebuild carries the old value + 1 across the drop: the counter never goes back', async () => {
    const fx = await fixture('write seq rebuild');
    await fx.write(f.TREE);
    await fx.write(f.writeA(1));
    const before = await fx.seq();
    expect(before).toBeGreaterThan(0);
    // Another tier set rebuilds the graph (decision 256), as a schema change does.
    const report = await bootstrapSchema(fx.raw, { tiers: [] });
    expect(report.schemaVersion.action).toBe('rebuilt');
    expect(await fx.seq()).toBe((before ?? Number.NaN) + 1);
    expect((await fx.store.stats()).nodeCount).toBe(1);
  });

  // Round two (review): a META_DATA without a schema_version reads as 'created' with no drop; the
  // MERGE finds it, and the counter it holds is kept, never reset.
  it('a bootstrap that finds a META_DATA without a schema_version keeps its write_seq', async () => {
    const graph = await openTestGraph('write seq half meta');
    onTestFinished(() => graph.close());
    await graph.client.query('CREATE (:META_DATA {write_seq: 3})');
    expect((await bootstrapSchema(graph.client)).schemaVersion.action).toBe('created');
    const rows = (
      await graph.client.roQuery<{ s: unknown }>('MATCH (m:META_DATA) RETURN m.write_seq AS s')
    ).data;
    expect(rows).toEqual([{ s: 3 }]);
  });

  it('a rebuild of a graph whose META_DATA has no write_seq starts it at 0', async () => {
    const graph = await openTestGraph('write seq legacy');
    onTestFinished(() => graph.close());
    await graph.client.query('CREATE (:META_DATA {schema_version: 1, tiers: []})');
    const report = await bootstrapSchema(graph.client);
    expect(report.schemaVersion.action).toBe('rebuilt');
    const rows = (
      await graph.client.roQuery<{ s: unknown }>('MATCH (m:META_DATA) RETURN m.write_seq AS s')
    ).data;
    expect(rows).toEqual([{ s: 0 }]);
  });
});
