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
