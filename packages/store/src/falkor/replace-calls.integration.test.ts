// Issue 113: replace-file and delete-file run their scope delete, and each clause that yields a row per node
// or edge, in a CALL of its own. Two things a CALL could break, on a real FalkorDB (C-STORE INV-3, INV-20,
// INV-25): a failure in any of them must still take the whole statement back, and one that matches or writes
// nothing must still hand on the row that the sweep, the FILE update and the outcome run on. The guards
// (stale seq, unchanged revision, no FILE) are the planned-statement case of falkor-store.integration.test.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { harnessAvailable, openTestGraph, type TestGraph } from '../../test/support/falkordb';
import { contractFixtures as f } from '../../test/support/graph-store-contract';
import { assertGraphInvariants } from '../../test/support/invariants';
import { assertSchemaConformance } from '../../test/support/schema-conformance';
import type { WriteOp, WritePlanner } from '../contract';
import { bootstrapSchema } from './bootstrap';
import { createCypherPlanner } from './cypher';
import { createFalkorStore } from './falkor-store';
import type { FalkorGraphClient, FalkorStore, QueryOptions } from './types';

const available = harnessAvailable();

const A_G = 'file:a.py:METHOD:g';
const S_G = '`a.py`/g().';
const S_B = '`pkg/b.py`/';
const FILE_ROW = { label: 'FILE', key: 'a.py', properties: { loc: 7 } } as const;
const ROWS = [
  f.moduleRow(f.A_MOD, 'a.py', f.REV_A2, 'a'),
  f.methodRow(A_G, 'a.py', f.REV_A2, 'g'),
  f.symbolRow(f.S_A, 'module'),
  f.symbolRow(S_G, 'function'),
  FILE_ROW,
];
const EDGES = [
  f.edge('DECLARES', f.MOD(f.A_MOD), f.METHOD(A_G)),
  f.edge('DEFINES', f.MOD(f.A_MOD), f.SYM(f.S_A)),
  f.edge('DEFINES', f.METHOD(A_G), f.SYM(S_G)),
  f.edge('SOURCE_FILE', f.MOD(f.A_MOD), f.FILE('a.py')),
];
const callAt = (i: number): string => `file:a.py:CALL:$root:${String(i)}`;
/** A use of f in a.py's module. */
const useAt = (line: number) =>
  f.edge('REFERENCES', f.MOD(f.A_MOD), f.SYM(f.S_F), { line, column: 0, status: 'resolved' });
/** The params a row clause reads, in clause order: nodes0, nodes1, ..., edges0, ... */
const clausesOf = (params: Readonly<Record<string, unknown>>): string[] =>
  Object.keys(params).filter((name) => /^(nodes|edges)\d+$/.test(name));

describe.skipIf(!available)('FalkorStore: the CALLs of a file statement (issue 113)', () => {
  let graph: TestGraph;
  let store: FalkorStore;
  /** How many rows the reply of each query with an outcome had. */
  const outcomeRows: number[] = [];
  /** Breaks the params of the next statements. */
  let breaks: ((params: Record<string, unknown>) => Record<string, unknown>) | undefined;

  /** Everything the graph holds, the store's own bookkeeping (code_seq, code_revision_id) included. */
  async function everything(): Promise<string[]> {
    const nodes = await graph.client.roQuery(
      'MATCH (n) RETURN labels(n) AS labels, properties(n) AS properties',
    );
    const edges = await graph.client.roQuery(
      'MATCH (a)-[r]->(b) RETURN type(r) AS type, properties(r) AS properties, ' +
        'properties(a) AS source, properties(b) AS target',
    );
    return [...nodes.data, ...edges.data].map((row) => JSON.stringify(row)).toSorted();
  }

  /** The keys of a.py's nodes, its FILE apart. */
  const codeKeys = async (): Promise<string[]> =>
    (await store.readFile(f.wp('a.py'))).nodes
      .filter(({ label }) => label !== 'FILE')
      .map(({ key }) => key)
      .toSorted();

  beforeEach(async () => {
    breaks = undefined;
    graph = await openTestGraph('replace calls');
    await bootstrapSchema(graph.client);
    const base = createCypherPlanner();
    const planner: WritePlanner = {
      plan(op) {
        const plan = base.plan(op);
        const broken = breaks;
        if (broken === undefined) return plan;
        return {
          ...plan,
          statements: plan.statements.map((s) => ({ ...s, params: broken({ ...s.params }) })),
        };
      },
      planOverlay: (batch) => base.planOverlay(batch),
      planScopeDelete: (scope) => base.planScopeDelete(scope),
      allowedLabels: base.allowedLabels,
      allowedEdgeTypes: base.allowedEdgeTypes,
    };
    const { client } = graph;
    const counting: FalkorGraphClient = {
      graphName: client.graphName,
      async query<T>(
        cypher: string,
        params?: Readonly<Record<string, unknown>>,
        opts?: QueryOptions,
      ) {
        const reply = await client.query<T>(cypher, params, opts);
        if (cypher.includes('AS outcome')) outcomeRows.push(reply.data.length);
        return reply;
      },
      roQuery: (cypher, params, opts) => client.roQuery(cypher, params, opts),
      raw: (args) => client.raw(args),
      listGraphs: () => client.listGraphs(),
      dropGraph: () => client.dropGraph(),
      close: () => client.close(),
    };
    store = createFalkorStore({ client: counting, planner });
    await store.open();
    await store.write(f.TREE);
    await store.write(f.writeA(1));
    await store.write(f.writeB(1));
    outcomeRows.length = 0;
  });

  afterEach(async () => {
    try {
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

  it('a failure in any clause, at its first row or its last, takes the whole statement back (INV-20)', async () => {
    const op = f.replace('a.py', 2, f.REV_A2, ROWS, EDGES);
    const clauses = clausesOf(createCypherPlanner().plan(op).statements[0]?.params ?? {});
    // MODULE, METHOD and SYMBOL rows; DECLARES, DEFINES and SOURCE_FILE edges.
    expect(clauses.filter((name) => name.startsWith('nodes'))).toHaveLength(3);
    expect(clauses.filter((name) => name.startsWith('edges'))).toHaveLength(3);
    const before = await everything();
    /** A map is no property value, and a key that no node has is a missing endpoint. */
    const faults = clauses.flatMap((clause) =>
      (clause.startsWith('nodes')
        ? [{ props: { broken: { a: 'map' } } }]
        : [{ from: 'nowhere' }, { to: 'nowhere' }]
      ).flatMap((fault) => [0, -1].map((at) => ({ clause, fault, at }))),
    );
    expect(faults).toHaveLength(18);
    const left: unknown[] = [];
    for (const { clause, fault, at } of faults) {
      breaks = (params) => {
        const given = params[clause];
        const rows: unknown[] = Array.isArray(given) ? [...given] : [];
        const index = at === 0 ? 0 : rows.length - 1;
        rows[index] = Object.assign({}, rows[index], fault);
        return { ...params, [clause]: rows };
      };
      // oxlint-disable-next-line no-await-in-loop -- each on the graph the last left
      const wrote = await store.write(op).then(
        () => true,
        () => false,
      );
      // oxlint-disable-next-line no-await-in-loop
      const now = await everything();
      left.push({ clause, fault, at, wrote, isAsBefore: now.join() === before.join() });
    }
    expect(left).toEqual(
      faults.map((fault) => Object.assign({ wrote: false, isAsBefore: true }, fault)),
    );
    // And nothing of the failures stands in the way of the write itself.
    breaks = undefined;
    expect(await store.write(op)).toMatchObject({ applied: true, nodesDeleted: 2 });
  });

  // pkg/b.py calls f, so f's SYMBOL stays whatever becomes of a.py. S_A is a.py's alone.
  const REPLACES = [
    ['every group', ROWS, EDGES, [f.A_MOD, A_G], [f.S_A, S_G], []],
    ['no edge', ROWS, [], [f.A_MOD, A_G], [], [S_G]],
    ['its FILE row alone', [FILE_ROW], [], [], [], []],
    ['no row at all', [], [], [], [], []],
  ] as const;
  it.each(
    REPLACES.flatMap(([what, rows, edges, nodes, symbols, swept]) =>
      (['code', 'no code'] as const).map((old) => ({
        what,
        rows,
        edges,
        nodes,
        symbols,
        swept,
        old,
      })),
    ),
  )(
    'a file with $old, replaced with $what: one outcome row, the old code gone, the orphans swept, the FILE written',
    async ({ rows, edges, nodes, symbols, swept, old }) => {
      if (old === 'no code') await store.write(f.del('a.py', 2));
      outcomeRows.length = 0;
      const receipt = await store.write(f.replace('a.py', 3, f.REV_A2, rows, edges));
      // S_A goes when a.py had it, or brings it, and nothing reaches it any more.
      const goes = symbols.length === 0 && (old === 'code' || rows.length > 1) ? [f.S_A] : [];
      const removed = [...goes, ...swept].toSorted();
      expect(receipt.applied).toBe(true);
      expect(receipt.removedSymbolIds ?? []).toEqual(removed);
      expect(receipt.nodesDeleted).toBe((old === 'code' ? 2 : 0) + removed.length);
      expect(outcomeRows).toEqual([1]);
      expect(await codeKeys()).toEqual([...nodes].toSorted());
      expect((await store.nodeKeys('SYMBOL')).toSorted()).toEqual(
        [...symbols, S_B, f.S_F].toSorted(),
      );
      const file = await graph.client.roQuery(
        "MATCH (f:FILE {path: 'a.py'}) RETURN f.code_seq AS seq, f.code_revision_id AS revision, f.status AS status",
      );
      expect(file.data).toEqual([{ seq: 3, revision: f.REV_A2, status: 'ready' }]);
    },
  );

  it.each([
    ['code', [f.S_A], 3],
    ['no code', [], 0],
  ] as const)(
    'a file with %s, deleted: one outcome row, the orphans swept, its seq recorded',
    async (old, removedSymbolIds, nodesDeleted) => {
      if (old === 'no code') await store.write(f.del('a.py', 2));
      outcomeRows.length = 0;
      const op: WriteOp = f.del('a.py', 3);
      const receipt = await store.write(op);
      expect([receipt.applied, receipt.nodesDeleted]).toEqual([true, nodesDeleted]);
      expect(receipt.removedSymbolIds ?? []).toEqual(removedSymbolIds);
      expect(outcomeRows).toEqual([1]);
      expect(await codeKeys()).toEqual([]);
      expect((await store.nodeKeys('SYMBOL')).toSorted()).toEqual([f.S_F, S_B].toSorted());
      const file = await graph.client.roQuery(
        "MATCH (f:FILE {path: 'a.py'}) RETURN f.code_seq AS seq, f.code_revision_id AS revision",
      );
      expect(file.data).toEqual([{ seq: 3, revision: null }]);
    },
  );

  // Above 1,000 edges the unchanged compare runs type by type (cypher.ts, resolveEdgesHeld).
  it('a big file written again is unchanged, and is replaced when one resolve edge of any type differs', async () => {
    const TYPE = 'file:a.py:TYPE_DECL:T';
    const methods = Array.from({ length: 900 }, (_, i) => `file:a.py:METHOD:m${String(i)}`);
    const common = { file: 'a.py', revision_id: f.REV_A2, range: '1:0-3:0', status: 'ready' };
    const nodes = [
      f.moduleRow(f.A_MOD, 'a.py', f.REV_A2, 'a'),
      ...methods.map((key) => f.methodRow(key, 'a.py', f.REV_A2, 'm')),
      ...Array.from({ length: 60 }, (_, i) => ({
        label: 'CALL' as const,
        key: callAt(i),
        properties: { callee_name: 'f', args_count: 0, kind: 'call', ...common },
      })),
      {
        label: 'TYPE_DECL' as const,
        key: TYPE,
        properties: {
          name: 'T',
          kind: 'class',
          exported: true,
          structural: false,
          bases_complete: true,
          ...common,
        },
      },
      f.symbolRow(f.S_F, 'function'),
      f.symbolRow(S_B, 'module'),
    ];
    const resolved = [
      ...Array.from({ length: 60 }, (_, i) =>
        f.edge('CALLS', ['CALL', callAt(i)], f.SYM(f.S_F), { status: 'resolved' }),
      ),
      ...Array.from({ length: 60 }, (_, line) => useAt(line)),
      f.edge('INHERITS_FROM', ['TYPE_DECL', TYPE], f.SYM(S_B), { relation: 'extends' }),
    ];
    const declared = methods.map((key) => f.edge('DECLARES', f.MOD(f.A_MOD), f.METHOD(key)));
    let seq = 1;
    /** Writes the file with these resolve edges: whether it was replaced. */
    const replaced = async (edges: readonly (typeof resolved)[number][]): Promise<boolean> => {
      seq += 1;
      const all = [...declared, ...edges];
      expect(all.length).toBeGreaterThan(1000);
      return (await store.write(f.replace('a.py', seq, f.REV_A2, nodes, all))).applied;
    };
    const [last, ...others] = resolved.toReversed();
    if (last === undefined) throw new Error('no edge');
    expect([await replaced(resolved), await replaced(resolved)]).toEqual([true, false]);
    // One edge of each type: another property, another target, another place, gone, one more.
    const changes = {
      'a call resolved otherwise': resolved.with(0, {
        ...f.edge('CALLS', ['CALL', callAt(0)], f.SYM(f.S_F), { status: 'ambiguous' }),
      }),
      'a call of something else': resolved.with(
        0,
        f.edge('CALLS', ['CALL', callAt(0)], f.SYM(S_B), { status: 'resolved' }),
      ),
      'a use elsewhere': resolved.with(60, useAt(999)),
      'another base': [
        ...others,
        f.edge('INHERITS_FROM', ['TYPE_DECL', TYPE], f.SYM(f.S_F), { relation: 'extends' }),
      ],
      'no base': others,
      'one more use': [...resolved, useAt(999)],
    };
    const answers: Record<string, boolean[]> = {};
    for (const [what, edges] of Object.entries(changes)) {
      // oxlint-disable-next-line no-await-in-loop -- each on what the last left
      answers[what] = [await replaced(edges), await replaced(edges), await replaced(resolved)];
    }
    expect(answers).toEqual(
      Object.fromEntries(Object.keys(changes).map((what) => [what, [true, false, true]])),
    );
  });
});
