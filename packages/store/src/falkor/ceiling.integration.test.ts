// The U5 gate's runner-tolerant ceiling (07-milestones U5 gate.machine; sprint 75, controller
// decision 183b): "absolute ceiling ~200 ms per replace on the CI runner", on the synthetic
// 450-node/449-edge file of M-FALKOR-atomic (a MODULE declaring 449 METHODs, 449 DECLARES edges).
// After one untimed replace, each of five is timed around FalkorStore.write, so the store's
// pre-reads count too; test:falkordb runs the suites one file at a time, so no other suite's
// writes share the instance while it is timed. It also holds
// the gate's "receipt.statementCount === 1 for every replace-file" and "read-back after commit
// visible with no settling loop" for this file. The local p50 3-8 / p95 <= 16 ms band is
// tools/bench-falkor.mjs's to report, never this test's. Skips, reporting skipped, when cpg-test is
// not up on 6381; fails instead in the CI falkordb job (CPG_TEST_FALKORDB_REQUIRED=1).

import { describe, expect, it } from 'vitest';
import { harnessAvailable, openTestGraph } from '../../test/support/falkordb';
import { contractFixtures as f } from '../../test/support/graph-store-contract';
import { assertGraphInvariants } from '../../test/support/invariants';
import { assertSchemaConformance } from '../../test/support/schema-conformance';
import { bootstrapSchema } from './bootstrap';
import { createCypherPlanner } from './cypher';
import { createFalkorStore } from './falkor-store';

const available = harnessAvailable();
/** The U5 gate's ceiling per replace on the CI runner. */
const CEILING_MS = 200;
const METHODS = 449;
const REPLACES = 5;
/** A distinct 64-hex revision per seq, so every write is a replace, never a seq bump. */
const revision = (seq: number): string => seq.toString(16).padStart(2, '0').repeat(32);

const methodKey = (i: number): string => `file:a.py:METHOD:m${i}`;
const syntheticFile = (seq: number) => {
  const rev = revision(seq);
  const methods = Array.from({ length: METHODS }, (_, i) =>
    f.methodRow(methodKey(i), 'a.py', rev, `m${i}`),
  );
  return f.replace(
    'a.py',
    seq,
    rev,
    [f.moduleRow(f.A_MOD, 'a.py', rev, 'a'), ...methods],
    methods.map((m) => f.edge('DECLARES', f.MOD(f.A_MOD), f.METHOD(m.key))),
  );
};

describe.skipIf(!available)(
  'FalkorStore: the 450-node/449-edge replace on cpg-test (U5 gate)',
  () => {
    it('each replace is one statement, under ~200 ms, and read back at once', async () => {
      const graph = await openTestGraph('replace ceiling');
      const store = createFalkorStore({ client: graph.client });
      try {
        await bootstrapSchema(graph.client);
        await store.open();
        await store.write(f.TREE);
        // After the implementation (gate run): as a save does, the walker's FILE takes the new
        // revision before the file's replace, untimed. FileState.revision_id is that FILE's, and a
        // code node at another revision would be stale (staleNodes).
        const saveFile = (seq: number) =>
          store.write(f.mergeFs({ files: [f.fsFile('a.py', revision(seq))] }));
        // Round two (review): seq 1 is untimed, so a cold plan cache is not the sample. It writes
        // into an empty file scope; each timed replace then deletes the previous 450 nodes.
        await saveFile(1);
        expect(await store.write(syntheticFile(1))).toMatchObject({
          applied: true,
          statementCount: 1,
          nodesDeleted: 0,
        });
        const slow: string[] = [];
        for (let seq = 2; seq <= REPLACES + 1; seq++) {
          const op = syntheticFile(seq);
          expect([op.nodes.length, op.edges.length]).toEqual([450, 449]);
          // oxlint-disable-next-line no-await-in-loop -- the walker's half of the save, untimed
          await saveFile(seq);
          const t0 = performance.now();
          // oxlint-disable-next-line no-await-in-loop -- each replace is timed alone, in seq order
          const receipt = await store.write(op);
          const ms = performance.now() - t0;
          expect(receipt).toMatchObject({
            applied: true,
            statementCount: 1,
            nodesWritten: 450,
            edgesWritten: 449,
            nodesDeleted: 450,
          });
          if (ms >= CEILING_MS) slow.push(`seq ${seq}: ${ms.toFixed(1)} ms`);
          // Read back on the next round trips, with no retry (M-FALKOR-visibility): every node the
          // file owns is this revision's (none left from an earlier one, the MODULE included), and
          // the MODULE declares all 449 METHODs.
          // oxlint-disable-next-line no-await-in-loop
          const owned = await graph.client.roQuery<{ rev: string; n: number }>(
            'MATCH (n:CPG {file: $file}) RETURN n.revision_id AS rev, count(n) AS n',
            { file: 'a.py' },
          );
          // oxlint-disable-next-line no-await-in-loop
          const declared = await graph.client.roQuery<{ rev: string; n: number }>(
            'MATCH (:MODULE {id: $mod})-[:DECLARES]->(m:METHOD) RETURN m.revision_id AS rev, count(m) AS n',
            { mod: f.A_MOD },
          );
          // oxlint-disable-next-line no-await-in-loop
          const state = (await store.fileStates()).find((s) => s.file === 'a.py');
          // oxlint-disable-next-line no-await-in-loop
          const stale = await store.staleNodes();
          expect([owned.data, declared.data, state, stale]).toEqual([
            [{ rev: revision(seq), n: 450 }],
            [{ rev: revision(seq), n: METHODS }],
            { file: 'a.py', seq, revision_id: revision(seq), nodeCount: 450 },
            [],
          ]);
        }
        expect(slow).toEqual([]);
        await assertSchemaConformance(graph.client, { requireIndexes: true });
        await assertGraphInvariants(graph.client);
      } finally {
        try {
          await graph.client.dropGraph();
        } finally {
          await store.close();
        }
      }
    }, 30_000);
  },
);

// BMO-158 (controller decisions 194c and 196): the bench's sweep shapes (tools/bench-falkor.mjs,
// aliasGraph) each write under the same ceiling. A replace-file writes a MODULE that DEFINES s0, a
// SYMBOL per fqn and an ALIAS_OF per edge; a delete-file of the file then sweeps every SYMBOL. Both
// are timed around FalkorStore.write, after the same two writes, untimed, on a small graph of the
// shape (so a cold plan cache is not the sample). Receipts from C-STORE INV-25 and MemoryStore's
// counts: the op's rows and edges written, the MODULE and every SYMBOL deleted.
type AliasShape = 'chain' | 'diamond' | 'cycle';
const ALIAS_SHAPES: readonly (readonly [AliasShape, number])[] = [
  ['chain', 1000],
  ['diamond', 100],
  ['diamond', 1000],
  ['cycle', 1000],
];
/** A statement 10x past the ceiling fails as TIMEOUT rather than holding cpg-test. */
const SHAPE_TIMEOUT_MS = 2000;

/**
 * As tools/bench-falkor.mjs aliasGraph: chain [i, i+1]; cycle the chain and [size-1, 0]; diamond a
 * chain of diamonds, stage k with top t = 3k: [t, t+1], [t, t+2], [t+1, t+3], [t+2, t+3].
 */
function aliasEdges(shape: AliasShape, size: number): (readonly [number, number])[] {
  const edges: (readonly [number, number])[] = [];
  if (shape === 'diamond') {
    for (let t = 0; t + 3 < size; t += 3)
      edges.push([t, t + 1], [t, t + 2], [t + 1, t + 3], [t + 2, t + 3]);
    return edges;
  }
  for (let i = 0; i + 1 < size; i += 1) edges.push([i, i + 1]);
  if (shape === 'cycle') edges.push([size - 1, 0]);
  return edges;
}

/** The replace-file at `seq` and the delete-file at `seq + 1` of a.py for one shape. */
function shapeOps(shape: AliasShape, size: number, prefix: string, seq: number, rev: string) {
  const fqns = Array.from({ length: size }, (_, i) => `\`a.py\`/${prefix}${i}.`);
  const at = (i: number): string => fqns[i] ?? '';
  const edges = aliasEdges(shape, size);
  const write = f.replace(
    'a.py',
    seq,
    rev,
    [f.moduleRow(f.A_MOD, 'a.py', rev, 'a'), ...fqns.map((fqn) => f.symbolRow(fqn, 'variable'))],
    [
      f.edge('DEFINES', f.MOD(f.A_MOD), f.SYM(at(0))),
      ...edges.map(([from, to]) => f.edge('ALIAS_OF', f.SYM(at(from)), f.SYM(at(to)))),
    ],
  );
  return { fqns, edges, write, sweep: f.del('a.py', seq + 1) };
}

describe.skipIf(!available)(
  'FalkorStore: the INV-25 sweep on the bench alias shapes (BMO-158)',
  () => {
    it.each(ALIAS_SHAPES)(
      '%s %i: the replace-file and the delete-file that sweeps it, each under ~200 ms',
      async (shape, size) => {
        const graph = await openTestGraph(`sweep ceiling ${shape} ${size}`);
        const store = createFalkorStore({
          client: graph.client,
          planner: createCypherPlanner({ timeoutMs: SHAPE_TIMEOUT_MS }),
        });
        try {
          await bootstrapSchema(graph.client);
          await store.open();
          await store.write(f.TREE);
          const warm = shapeOps(shape, shape === 'diamond' ? 4 : 3, 'w', 1, f.REV_A);
          expect((await store.write(warm.write)).applied).toBe(true);
          expect((await store.write(warm.sweep)).applied).toBe(true);

          const { fqns, edges, write, sweep } = shapeOps(shape, size, 's', 3, f.REV_A2);
          const t0 = performance.now();
          const written = await store.write(write);
          const writeMs = performance.now() - t0;
          const t1 = performance.now();
          const swept = await store.write(sweep);
          const sweepMs = performance.now() - t1;

          expect(written).toMatchObject({
            applied: true,
            statementCount: 1,
            nodesWritten: size + 1,
            edgesWritten: edges.length + 1,
            nodesDeleted: 0,
          });
          expect(written.removedSymbolIds).toBeUndefined();
          expect(swept).toMatchObject({
            applied: true,
            statementCount: 1,
            nodesWritten: 0,
            edgesWritten: 0,
            nodesDeleted: size + 1,
          });
          expect(swept.removedSymbolIds).toEqual(
            fqns.toSorted((a, b) => Number(a > b) - Number(a < b)),
          );
          expect(await store.nodeKeys('SYMBOL')).toEqual([]);
          expect(
            [
              ['replace-file', writeMs],
              ['delete-file', sweepMs],
            ].filter(([, ms]) => Number(ms) >= CEILING_MS),
          ).toEqual([]);
          await assertSchemaConformance(graph.client, { requireIndexes: true });
          await assertGraphInvariants(graph.client);
        } finally {
          try {
            await graph.client.dropGraph();
          } finally {
            await store.close();
          }
        }
      },
      30_000,
    );
  },
);
