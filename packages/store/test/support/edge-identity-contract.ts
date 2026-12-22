// verifyEdgeIdentity (L2c, controller decision 250): a store tells two edges apart by (source,
// type, target) and the values of the edge type's declared identity properties (CFG's `kind`,
// REACHING_DEF's `variable`). So parallel edges between one pair stay apart, rows repeating the
// whole identity still merge (C-STORE INV-24), an edge type that declares none keeps (source, type,
// target), and a replace-file or delete-file removes every parallel edge with its file. MemoryStore
// (packages/sink/src/memory-store.edge-identity.test.ts) and FalkorStore
// (src/falkor/edge-identity.integration.test.ts, the 6381 harness) run this identical suite.
// A row of an identity edge type missing its identity value is refused (controller decision 251).
// Expected values are written by hand from decisions 250 and 251 and INV-24, never from running a
// store. Rows carry every property the schema requires, as graph-store-contract.ts's do.

import type { GraphPayload, NodeLabel } from '@cpg/model';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { EdgeRow, GraphStore, NodeRow, WriteOp } from '../../src/contract';
import { storeErrorCode } from '../../src/error';
import { contractFixtures as f } from './graph-store-contract';

export interface EdgeIdentityHarness {
  readonly store: GraphStore;
  /** The store's whole-graph read (controller decision 198a). */
  readAll(): Promise<GraphPayload>;
  /** Run after each test (FalkorStore: schema conformance and the graph invariants). */
  verify?(): Promise<void>;
  teardown(): Promise<void>;
}

const A_F = 'file:a.py:METHOD:f';
const S0 = 'file:a.py:STATEMENT:f:0';
const S1 = 'file:a.py:STATEMENT:f:1';
const EXIT = 'file:a.py:METHOD_RETURN:f';
type End = readonly [NodeLabel, string];
const STATEMENT = (key: string): End => ['STATEMENT', key];
const ENTRY: End = ['METHOD', A_F];
const EXIT_END: End = ['METHOD_RETURN', EXIT];

/** f's statement tier at `rev`: two STATEMENTs and the exit. */
const tierRows = (rev: string): NodeRow[] => [
  {
    label: 'STATEMENT',
    key: S0,
    properties: { statement_type: 'expression', file: 'a.py', revision_id: rev, range: '2:4-2:12' },
  },
  {
    label: 'STATEMENT',
    key: S1,
    properties: { statement_type: 'assignment', file: 'a.py', revision_id: rev, range: '3:4-3:9' },
  },
  {
    label: 'METHOD_RETURN',
    key: EXIT,
    properties: { file: 'a.py', revision_id: rev, range: '1:0-3:9' },
  },
];
const cfg = (from: End, to: End, kind: string): EdgeRow => f.edge('CFG', from, to, { kind });
const reach = (variable: string): EdgeRow =>
  f.edge('REACHING_DEF', STATEMENT(S0), STATEMENT(S1), { variable });

/** a.py (f with its tier) at `seq` and `rev`, its structural edges plus `edges`. */
function writeTier(seq: number, rev: string, edges: readonly EdgeRow[]): WriteOp {
  const base = f.writeA(seq, rev);
  if (base.kind !== 'replace-file') throw new Error('writeA is a replace-file');
  return f.replace('a.py', seq, rev, [...base.nodes, ...tierRows(rev)], [...base.edges, ...edges]);
}

const short = (id: string) => id.replace('file:a.py:', '').replace('file:pkg/b.py:', 'b:');
/** An edge's properties as JSON with its keys sorted, so two stores' key orders compare equal. */
const canonical = (data: Readonly<Record<string, unknown>> = {}): string =>
  JSON.stringify(
    Object.fromEntries(Object.entries(data).toSorted(([a], [b]) => a.localeCompare(b))),
  );
/** Every stored edge of `type`, as `from -> to {data}`, sorted. */
const edgesOf = (graph: GraphPayload, type: string): string[] =>
  graph.edges
    .filter((e) => e.type === type)
    .map((e) => `${short(e.source)} -> ${short(e.target)} ${canonical(e.data)}`)
    .toSorted();
/** The same rendering of readFile's edges of `type` (their ends are keys; a.py's keys are its ids). */
const rowsOf = (edges: readonly EdgeRow[], type: string): string[] =>
  edges
    .filter((e) => e.type === type)
    .map((e) => `${short(e.fromKey)} -> ${short(e.toKey)} ${canonical(e.properties)}`)
    .toSorted();

/** The StoreError code `p` rejects with, else 'resolved' or a description. */
async function rejection(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return 'resolved';
  } catch (error) {
    return storeErrorCode(error) ?? `not a StoreError: ${String(error)}`;
  }
}

const F_SYMBOL = ['SYMBOL', '`a.py`/f().'] as const;
/** A use of a.py's f by f itself, at a place. */
const used = (line: number, column: number): EdgeRow =>
  f.edge('REFERENCES', ENTRY, F_SYMBOL, {
    line,
    column,
    status: 'resolved',
  });

/** For FalkorStore-only cases (its read order): f's statement tier written with `edges`. */
export const edgeIdentityFixtures = { S0, S1, EXIT, STATEMENT, EXIT_END, cfg, writeTier } as const;

export function verifyEdgeIdentity(
  name: string,
  createHarness: () => Promise<EdgeIdentityHarness>,
  options: { readonly skip?: boolean } = {},
): void {
  describe.skipIf(options.skip ?? false)(`${name}: edge identity (controller decision 250)`, () => {
    let h: EdgeIdentityHarness;
    const write = async (...ops: readonly WriteOp[]) => {
      for (const op of ops) await h.store.write(op);
    };
    beforeEach(async () => {
      h = await createHarness();
      await h.store.open();
      await write(f.TREE);
    });
    afterEach(async () => {
      try {
        await h.verify?.();
      } finally {
        await h.teardown();
      }
    });

    it('two CFG rows between one pair with different kinds are two edges, each with its kind', async () => {
      // Round two (review): next edges that share only their source (S0 -> EXIT, S0 -> S1) or only
      // their target (ENTRY -> EXIT, S0 -> EXIT) stay apart too, so an identity that drops an end fails.
      await write(
        writeTier(1, f.REV_A, [
          cfg(ENTRY, STATEMENT(S0), 'next'),
          cfg(STATEMENT(S0), EXIT_END, 'next'),
          cfg(STATEMENT(S0), EXIT_END, 'exception'),
          cfg(STATEMENT(S0), STATEMENT(S1), 'next'),
          cfg(ENTRY, EXIT_END, 'next'),
        ]),
      );
      const expected = [
        'METHOD:f -> METHOD_RETURN:f {"kind":"next"}',
        'METHOD:f -> STATEMENT:f:0 {"kind":"next"}',
        'STATEMENT:f:0 -> METHOD_RETURN:f {"kind":"exception"}',
        'STATEMENT:f:0 -> METHOD_RETURN:f {"kind":"next"}',
        'STATEMENT:f:0 -> STATEMENT:f:1 {"kind":"next"}',
      ];
      expect(edgesOf(await h.readAll(), 'CFG')).toEqual(expected);
      // Round two (review): readFile gives the parallel pair too.
      expect(rowsOf((await h.store.readFile(f.wp('a.py'))).edges, 'CFG')).toEqual(expected);
    });

    it('two REACHING_DEF rows between one pair for two variables are two edges', async () => {
      await write(writeTier(1, f.REV_A, [reach('b'), reach('a')]));
      expect(edgesOf(await h.readAll(), 'REACHING_DEF')).toEqual([
        'STATEMENT:f:0 -> STATEMENT:f:1 {"variable":"a"}',
        'STATEMENT:f:0 -> STATEMENT:f:1 {"variable":"b"}',
      ]);
    });

    // Loop 13 decision 596: a use's place tells it apart. Lines and columns are ints, not strings.
    it('two REFERENCES of one function from one METHOD are two edges when a line or a column differs', async () => {
      await write(
        writeTier(1, f.REV_A, [used(2, 4), used(2, 14), used(3, 4), used(2, 4), used(2, 0)]),
      );
      const edges = edgesOf(await h.readAll(), 'REFERENCES');
      expect(edges.map((e) => e.slice(e.indexOf('{')))).toEqual([
        // Column 0 is a place like any other.
        '{"column":0,"line":2,"status":"resolved"}',
        '{"column":14,"line":2,"status":"resolved"}',
        '{"column":4,"line":2,"status":"resolved"}',
        '{"column":4,"line":3,"status":"resolved"}',
      ]);
    });

    it('rows repeating the whole identity still merge into one edge (INV-24)', async () => {
      await write(
        writeTier(1, f.REV_A, [
          cfg(STATEMENT(S0), EXIT_END, 'next'),
          cfg(STATEMENT(S0), EXIT_END, 'next'),
          reach('a'),
          reach('a'),
        ]),
      );
      const graph = await h.readAll();
      expect(edgesOf(graph, 'CFG')).toEqual(['STATEMENT:f:0 -> METHOD_RETURN:f {"kind":"next"}']);
      expect(edgesOf(graph, 'REACHING_DEF')).toEqual([
        'STATEMENT:f:0 -> STATEMENT:f:1 {"variable":"a"}',
      ]);
    });

    it("an edge type that declares no identity property keeps (source, type, target): two rows are one edge, the later row's properties merged in", async () => {
      // Round two (review): the rows differ in status too, so a store that keys CALLS on any of its
      // single-valued string properties keeps two edges and fails. FalkorStore failed this on master
      // (the first row's status won: FalkorDB's MERGE ... SET order); the planner now merges the
      // rows first (controller decision 252).
      const first: EdgeRow = { ...f.CALLS_F, properties: { status: 'ambiguous' } };
      const later: EdgeRow = { ...f.CALLS_F, properties: { status: 'resolved', confidence: 0.5 } };
      await write(f.writeA(1), f.resolvedB(1, f.CARRIER, [first, later]));
      expect(edgesOf(await h.readAll(), 'CALLS')).toEqual([
        'b:CALL:$root:0 -> `a.py`/f(). {"confidence":0.5,"status":"resolved"}',
      ]);
    });

    it.each<[string, EdgeRow]>([
      ['a CFG row with no kind', f.edge('CFG', STATEMENT(S0), EXIT_END, {})],
      ['a CFG row whose kind is null', f.edge('CFG', STATEMENT(S0), EXIT_END, { kind: null })],
      ['a REACHING_DEF row with no variable', f.edge('REACHING_DEF', STATEMENT(S0), STATEMENT(S1))],
      ['a REFERENCES row with no line', f.edge('REFERENCES', ENTRY, F_SYMBOL, { column: 4 })],
      [
        'a REFERENCES row whose column is null',
        f.edge('REFERENCES', ENTRY, F_SYMBOL, { line: 2, column: null }),
      ],
    ])(
      '%s is refused with WRITE_SHAPE_VIOLATION and changes nothing (controller decision 251)',
      async (_name, bad) => {
        await write(writeTier(1, f.REV_A, [cfg(STATEMENT(S0), EXIT_END, 'next'), reach('a')]));
        const state = async (): Promise<readonly unknown[]> => [
          await h.store.readFile(f.wp('a.py')),
          await h.store.fileStates(),
          h.store.auditLog(),
        ];
        const before = await state();
        const op = writeTier(2, f.REV_A2, [cfg(ENTRY, STATEMENT(S0), 'next'), bad]);
        expect(await rejection(h.store.write(op))).toBe('WRITE_SHAPE_VIOLATION');
        expect(await state()).toEqual(before);
      },
    );

    it('a replace-file removes every parallel edge: rewritten with only the next edge, only it remains', async () => {
      await write(
        writeTier(1, f.REV_A, [
          cfg(STATEMENT(S0), EXIT_END, 'next'),
          cfg(STATEMENT(S0), EXIT_END, 'exception'),
          reach('a'),
          reach('b'),
        ]),
        writeTier(2, f.REV_A2, [cfg(STATEMENT(S0), EXIT_END, 'next')]),
      );
      const graph = await h.readAll();
      expect(edgesOf(graph, 'CFG')).toEqual(['STATEMENT:f:0 -> METHOD_RETURN:f {"kind":"next"}']);
      expect(edgesOf(graph, 'REACHING_DEF')).toEqual([]);
    });

    it('a delete-file removes every parallel edge', async () => {
      await write(
        writeTier(1, f.REV_A, [
          cfg(STATEMENT(S0), EXIT_END, 'next'),
          cfg(STATEMENT(S0), EXIT_END, 'exception'),
          reach('a'),
          reach('b'),
        ]),
        f.del('a.py', 2),
      );
      const graph = await h.readAll();
      expect([edgesOf(graph, 'CFG'), edgesOf(graph, 'REACHING_DEF')]).toEqual([[], []]);
    });
  });
}
