// FalkorStore against the C-STORE GraphStore contract on the cpg-test harness (U5 gate: "C-STORE
// suites green: verifyGraphStoreContract against ... FalkorStore (integration, 6381 harness)").
// Every test ends with schema conformance (indexes and constraints required, after bootstrapSchema)
// and the graph invariants. The whole contract half skips, reporting skipped, when cpg-test is not
// up on 6381 or its nonce does not match (`bun run db:test:up` starts it). The harness-guard half
// below needs no FalkorDB and always runs; its expected values come from the U5.1.3 acceptance
// ("refuses a foreign instance three ways") and the brief (6381, cpg_test_, the instance nonce).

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
  readRecordedNonce,
  testGraphKey,
} from '../../test/support/falkordb';
import { verifyGraphStoreContract } from '../../test/support/graph-store-contract';
import { assertGraphInvariants } from '../../test/support/invariants';
import { assertSchemaConformance } from '../../test/support/schema-conformance';
import type { Properties } from '../contract';
import { bootstrapSchema } from './bootstrap';
import { createFalkorStore } from './falkor-store';

const available = harnessAvailable();

describe('the integration harness refuses a foreign instance (no FalkorDB needed)', () => {
  it('dials 6381 only: 6379 (the owner) and 6382 (cpg-dev) are refused', () => {
    expect(() => assertHarnessPort(6381)).not.toThrow();
    expect(() => assertHarnessPort(6379)).toThrow('the harness only dials port 6381, not 6379');
    expect(() => assertHarnessPort(6382)).toThrow('the harness only dials port 6381, not 6382');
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
    expect(() => assertNonce('n1', 'n1')).not.toThrow();
    expect(() => assertNonce('n1', 'n2')).toThrow('is NOT the instance db:test:up started');
    expect(() => assertNonce('n1', null)).toThrow('cpg:harness:instance is unset');
    expect(() => assertNonce(undefined, 'n1')).toThrow('no instance record');
    // No record under a directory that holds none.
    expect(readRecordedNonce('/nonexistent-cpg-root')).toBeUndefined();
    // ...and so the harness is not available there: answered without dialling anything.
    expect(harnessAvailable('/nonexistent-cpg-root')).toBe(false);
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
