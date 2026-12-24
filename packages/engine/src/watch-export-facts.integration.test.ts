// MANIFEST.entries, IMPORT.is_reexport and METHOD.name_unread over saves, against a real FalkorDB (the harness port
// CPG_TEST_FALKORDB_PORT picks; loop 14 decisions 665, 667 and 668): what no longer holds is gone from the
// stored node, and does not stay beside the new values. The cases, and why, are test/support/export-fact-cases.ts's; the
// same ones on the memory store are in watch-unused-function.test.ts.
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { bootstrapSchema, createFalkorStore, type FalkorGraphClient } from '@cpg/store';
import { afterEach, describe, expect, it, onTestFinished } from 'vitest';
import { HARNESS_PORT, harnessAvailable, openTestGraph } from '../../store/test/support/falkordb';
import {
  EXPORT_FACT_FILES,
  EXPORT_FACT_SAVES,
  FIRST_EXPORT_FACTS,
  type ExportFacts,
} from '../test/support/export-fact-cases';
import { firingBackend } from '../test/support/index-removal-cases';
import { put, treeIn } from '../test/support/verify-cases';
import { createEngine } from './engine';
import type { StoreTarget, WatchEvent } from './port';

// At module load: with CPG_TEST_FALKORDB_REQUIRED=1 and no harness this throws, so the suite fails
// rather than skips (tools/prove-gates.mjs).
const available = harnessAvailable();

const TARGET: StoreTarget = { host: '127.0.0.1', port: HARNESS_PORT, graph: 'cpg-test' };

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

/** The facts as FalkorDB holds them; each MATCH finds one node, or the row is missing and this throws. */
async function storedFacts(client: FalkorGraphClient): Promise<ExportFacts> {
  const { data } = await client.roQuery<ExportFacts>(
    "MATCH (n:MANIFEST {file: 'package.json'}), (y:MANIFEST {file: 'pyproject.toml'}), " +
      "(i:IMPORT {file: 'b.ts'}), (f:METHOD {file: 'a.ts', name: 'f'}) " +
      'RETURN n.entries AS npm, y.entries AS pypi, i.is_reexport AS reexport, f.name_unread AS unread',
  );
  const [facts] = data;
  if (facts === undefined || data.length > 1) throw new Error(`${String(data.length)} rows`);
  return facts;
}

describe.skipIf(!available)('the facts of exported functions, in FalkorDB', () => {
  it('each save leaves what the files say now, and nothing of what they said', async () => {
    const root = await treeIn(roots, EXPORT_FACT_FILES);
    const graph = await openTestGraph('export facts');
    onTestFinished(() => graph.close());
    await bootstrapSchema(graph.client);
    const backend = firingBackend();
    const engine = createEngine(
      { version: '0', consumers: { inspect: false, store: 'falkor', vscode: false } },
      {
        watchBackend: backend,
        openFalkor: async ({ queryTimeoutMs }) => {
          const store = createFalkorStore({ client: graph.client, queryTimeoutMs });
          await store.open();
          return {
            store,
            bootstrapReport: undefined,
            endpoint: { host: TARGET.host, port: TARGET.port },
            // The graph closes its client once, when the test has finished.
            close: () => Promise.resolve(),
          };
        },
      },
    );
    const session = await engine.connect(TARGET, { readOnly: false });
    const events: WatchEvent[] = [];
    const controller = new AbortController();
    const done = engine.watch(
      { config: { root, trailingMs: 5, ceilingMs: 50, cascadeBudgetMs: 60_000 }, session },
      (e) => events.push(e),
      controller.signal,
    );
    onTestFinished(async () => {
      controller.abort();
      await done;
    });
    await expect.poll(() => events.some((e) => e.kind === 'ready'), { timeout: 20_000 }).toBe(true);
    let want = FIRST_EXPORT_FACTS;
    expect(await storedFacts(graph.client)).toEqual(want);
    for (const [what, file, text, change] of EXPORT_FACT_SAVES) {
      want = { ...want, ...change };
      /* oxlint-disable no-await-in-loop -- one save after the other */
      await put(root, { [file]: text });
      backend.fire({
        kind: 'changed',
        path: join(root, file),
        entry: 'file',
        observedAt: Date.now(),
      });
      // The batch event can precede the store's last write by a tick.
      await expect
        .poll(() => storedFacts(graph.client).catch(String), { timeout: 20_000, message: what })
        .toEqual(want);
      /* oxlint-enable no-await-in-loop */
    }
  }, 120_000);
});
