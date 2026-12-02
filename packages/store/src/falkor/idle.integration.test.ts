// A FalkorClient on cpg-test outlives an idle period longer than its writeSocketTimeoutMs (sprint 74,
// controller decision 181c; C-STORE INV-19). queryTimeoutMs 1000 makes writeSocketTimeoutMs 2000, so
// a 3 s idle crosses it. Before the fix the socket timeout was an idle timeout that node-redis never
// re-dialled after, so the write after the idle period failed with 'The client is closed'. Skips,
// reporting skipped, when cpg-test is not up on 6381.

import { setTimeout as sleep } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { harnessAvailable, openTestGraph } from '../../test/support/falkordb';

const available = harnessAvailable();
const QUERY_TIMEOUT_MS = 1_000;
/** Longer than writeSocketTimeoutMs (2 * QUERY_TIMEOUT_MS). */
const IDLE_MS = 3_000;

describe.skipIf(!available)(
  'FalkorClient on cpg-test: a connection survives idle (decision 181c)',
  () => {
    it('opens, stays idle past writeSocketTimeoutMs, then writes and reads back', async () => {
      const graph = await openTestGraph('idle redial', { queryTimeoutMs: QUERY_TIMEOUT_MS });
      try {
        await sleep(IDLE_MS);
        await graph.client.query('CREATE (:IDLE_PROBE {k: $k})', { k: 'after idle' });
        const { data } = await graph.client.roQuery<{ k: string }>(
          'MATCH (n:IDLE_PROBE) RETURN n.k AS k',
        );
        expect(data).toEqual([{ k: 'after idle' }]);
      } finally {
        await graph.close();
      }
    }, 15_000);
  },
);
