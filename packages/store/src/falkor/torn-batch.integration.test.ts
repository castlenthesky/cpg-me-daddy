// The torn-batch test (C-STORE INV-20; DQ-10; U5.1.3 acceptance: "injects a fault (timeout via
// TIMEOUT 1 on a slowed statement) and asserts the prior subgraph is intact"). A planner wrapper
// sends the replace-file's one statement with timeoutMs 1; the statement is slowed by its size
// (1500 METHOD rows and their edges: M-FALKOR-atomic puts 450 nodes at ~6 ms, so it cannot finish
// in 1 ms). M-FALKOR-timeout: FalkorDB answers '-Query timed out' and rolls the write back fully;
// the store maps it, once, to StoreError TIMEOUT. A rejected write has no receipt, so no receipt is
// ever applied:true. Skips, reporting skipped, when cpg-test is not up on 6381.
// BMO-158 (controller decision 196.1): the same for a delete-file cut off inside its INV-25 sweep,
// after the sweep's transient anchor exists: the rollback leaves no anchor and no edge from one.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { TestGraph } from '../../test/support/falkordb';
import { harnessAvailable, openTestGraph } from '../../test/support/falkordb';
import { contractFixtures as f } from '../../test/support/graph-store-contract';
import { assertGraphInvariants } from '../../test/support/invariants';
import { assertSchemaConformance } from '../../test/support/schema-conformance';
import type { WritePlanner, WriteReceipt } from '../contract';
import { storeErrorCode } from '../error';
import { bootstrapSchema } from './bootstrap';
import { createCypherPlanner } from './cypher';
import { createFalkorStore } from './falkor-store';
import type { FalkorStore } from './types';

const available = harnessAvailable();
const SLOW_METHODS = 1500;
/**
 * A dead alias chain this long keeps the sweep busy (27 ms on cpg-test, sprint 80) while the
 * clauses before the sweep's anchor touch one MODULE; with its MODULE it stays under
 * maxRowsPerStatement (2401 rows and 2400 edges). Cut at TIMEOUT 1, cpg-test aborts it 12.7 ms in,
 * deep inside the sweep (the same point at TIMEOUT 10), and rolls it back whole.
 */
const DEAD_CHAIN = 2400;
/**
 * Every planned statement's TIMEOUT when not tearing: a sweep that ran this long (BMO-158's
 * exponential walk) fails as TIMEOUT rather than holding cpg-test.
 */
const PLAN_TIMEOUT_MS = 5000;

describe.skipIf(!available)('FalkorStore: a torn batch leaves the prior subgraph (INV-20)', () => {
  let graph: TestGraph;
  let store: FalkorStore;
  let tear = false;

  beforeEach(async () => {
    graph = await openTestGraph('torn batch');
    await bootstrapSchema(graph.client);
    const base = createCypherPlanner({ timeoutMs: PLAN_TIMEOUT_MS });
    // Fault injection: while `tear` is set, every planned statement carries TIMEOUT 1.
    const planner: WritePlanner = {
      plan(op) {
        const plan = base.plan(op);
        return tear
          ? { ...plan, statements: plan.statements.map((s) => ({ ...s, timeoutMs: 1 })) }
          : plan;
      },
      planOverlay: (batch) => base.planOverlay(batch),
      planScopeDelete: (scope) => base.planScopeDelete(scope),
      allowedLabels: base.allowedLabels,
      allowedEdgeTypes: base.allowedEdgeTypes,
    };
    store = createFalkorStore({ client: graph.client, planner });
    await store.open();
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

  it('a replace-file timed out mid-statement is a TIMEOUT, never applied, and changes nothing', async () => {
    await store.write(f.TREE);
    expect((await store.write(f.writeA(1))).applied).toBe(true);
    const snapshot = async () => ({
      file: await store.readFile(f.wp('a.py')),
      states: await store.fileStates(),
      stats: await store.stats(),
      symbols: (await store.nodeKeys('SYMBOL')).toSorted(),
      audit: store.auditLog(),
    });
    const before = await snapshot();

    const methods = Array.from({ length: SLOW_METHODS }, (_, i) =>
      f.methodRow(`file:a.py:METHOD:m${i}`, 'a.py', f.REV_A2, `m${i}`),
    );
    const slow = f.replace(
      'a.py',
      2,
      f.REV_A2,
      [f.moduleRow(f.A_MOD, 'a.py', f.REV_A2, 'a'), ...methods],
      [
        ...methods.map((m) => f.edge('DECLARES', f.MOD(f.A_MOD), f.METHOD(m.key))),
        f.edge('SOURCE_FILE', f.MOD(f.A_MOD), f.FILE('a.py')),
      ],
    );
    tear = true;
    let receipt: WriteReceipt | undefined;
    let error: unknown;
    try {
      receipt = await store.write(slow);
    } catch (caught) {
      error = caught;
    } finally {
      tear = false;
    }
    expect(receipt?.applied).not.toBe(true);
    expect(storeErrorCode(error)).toBe('TIMEOUT');
    expect(await snapshot()).toEqual(before);

    // The graph is usable at once (M-FALKOR-timeout): the next write applies.
    expect((await store.write(f.writeA(3, f.REV_A2))).applied).toBe(true);
  });

  it('a delete-file timed out inside its sweep is a TIMEOUT, changes nothing and commits no anchor (decision 196)', async () => {
    await store.write(f.TREE);
    // a.py's MODULE DEFINES s0, the head of a chain of DEAD_CHAIN SYMBOLs: deleting a.py leaves the
    // whole chain to the sweep.
    const fqns = Array.from({ length: DEAD_CHAIN }, (_, i) => `\`a.py\`/s${i}.`);
    const chain = f.replace(
      'a.py',
      1,
      f.REV_A,
      [
        f.moduleRow(f.A_MOD, 'a.py', f.REV_A, 'a'),
        ...fqns.map((fqn) => f.symbolRow(fqn, 'variable')),
      ],
      [
        f.edge('DEFINES', f.MOD(f.A_MOD), f.SYM(fqns[0] ?? '')),
        ...fqns.slice(1).map((fqn, i) => f.edge('ALIAS_OF', f.SYM(fqns[i] ?? ''), f.SYM(fqn))),
      ],
    );
    expect(await store.write(chain)).toMatchObject({ applied: true, nodesDeleted: 0 });
    const snapshot = async () => ({
      states: await store.fileStates(),
      stats: await store.stats(),
      symbols: (await store.nodeKeys('SYMBOL')).length,
      audit: store.auditLog(),
    });
    const before = await snapshot();

    tear = true;
    let receipt: WriteReceipt | undefined;
    let error: unknown;
    try {
      receipt = await store.write(f.del('a.py', 2));
    } catch (caught) {
      error = caught;
    } finally {
      tear = false;
    }
    expect(receipt?.applied).not.toBe(true);
    expect(storeErrorCode(error)).toBe('TIMEOUT');
    expect(await snapshot()).toEqual(before);
    const scaffold = await graph.client.roQuery<{ anchors: number; edges: number }>(
      'MATCH (n) WHERE size(labels(n)) = 0 OPTIONAL MATCH (n)-[e]->() ' +
        'RETURN count(DISTINCT n) AS anchors, count(e) AS edges',
    );
    expect(scaffold.data).toEqual([{ anchors: 0, edges: 0 }]);

    // Untimed, the same delete-file applies: the MODULE and the whole dead chain.
    const applied = await store.write(f.del('a.py', 3));
    expect(applied).toMatchObject({
      applied: true,
      nodesWritten: 0,
      edgesWritten: 0,
      nodesDeleted: DEAD_CHAIN + 1,
    });
    expect(applied.removedSymbolIds).toEqual(
      fqns.toSorted((a, b) => Number(a > b) - Number(a < b)),
    );
  }, 30_000);
});
