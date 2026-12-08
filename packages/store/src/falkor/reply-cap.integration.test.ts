// FalkorStore under FalkorDB's reply cap (BMO-203, C-STORE INV-31; controller decisions 353d and
// 353a Q3 (i)). The store's contract suite again, on a FalkorDB of this process's own whose
// RESULTSET_SIZE is 50 (test/support/small-cap-falkordb.ts), then what only a real server shows:
// readAll against FalkorDB's own count(n) per label and count(r) per type (decision 353a: the
// oracle), read() at the cap, the check naming a row a window lost, and counts that move during a
// read. Skips, reported skipped, when the FalkorDB suites are not wanted here (the cpg-test harness
// is down) or docker is absent; CPG_TEST_FALKORDB_REQUIRED=1 makes it fail instead (CI's falkordb
// job). Expected values come from the fixtures, C-STORE INV-31 and reply-cap.ts's spec, and the
// oracle's counts, never from the store under test.

import type { EdgeType, NodeLabel } from '@cpg/model';
import { EDGE_TYPES, NODE_LABELS } from '@cpg/model';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { TestGraph } from '../../test/support/falkordb';
import { falkorStoreHarness } from '../../test/support/falkor-store-harness';
import {
  replyCapFixtures as f,
  verifyGraphStoreContract,
} from '../../test/support/graph-store-contract';
import {
  SMALL_CAP,
  type SmallCapServer,
  smallCapAvailable,
  startSmallCapServer,
} from '../../test/support/small-cap-falkordb';
import { storeErrorCode } from '../error';
import { bootstrapSchema } from './bootstrap';
import { createFalkorStore } from './falkor-store';
import type { FalkorGraphClient, FalkorStore, QueryOptions, Timed } from './types';

const available = smallCapAvailable();
let server: SmallCapServer | undefined;
// Round two (reviews A8, B-F2): the start is held, so afterAll removes a container whose start
// outlived beforeAll's budget (a cold image pull: `docker run` up to 120 s, then up to 60 s to be
// ready) instead of leaving it to the process's exit or its own lifetime.
let starting: Promise<SmallCapServer> | undefined;
const START_BUDGET_MS = 240_000;

beforeAll(async () => {
  if (!available) return;
  starting = startSmallCapServer();
  server = await starting;
}, START_BUDGET_MS);

afterAll(async () => {
  const started = server ?? (await starting?.catch(() => undefined));
  started?.remove();
}, START_BUDGET_MS);

function smallCap(): SmallCapServer {
  if (server === undefined) throw new Error('the small-cap FalkorDB did not start');
  return server;
}

verifyGraphStoreContract(
  `FalkorStore under RESULTSET_SIZE ${String(SMALL_CAP)}`,
  async () => falkorStoreHarness(await smallCap().openGraph('reply cap contract')),
  { skip: !available },
);

type Rows = Readonly<Record<string, unknown>>;

/** `client` with roQuery answered by `roQuery`; every other call delegated. */
function withRoQuery(
  client: FalkorGraphClient,
  roQuery: (
    cypher: string,
    params: Readonly<Record<string, unknown>> | undefined,
    opts: QueryOptions | undefined,
  ) => Promise<Timed<Rows>>,
): FalkorGraphClient {
  return {
    graphName: client.graphName,
    query: (cypher, params, opts) => client.query(cypher, params, opts),
    async roQuery<T>(
      cypher: string,
      params?: Readonly<Record<string, unknown>>,
      opts?: QueryOptions,
    ): Promise<Timed<T>> {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the rows FalkorDB answered, as the caller asks
      return (await roQuery(cypher, params, opts)) as Timed<T>;
    },
    raw: (args) => client.raw(args),
    listGraphs: () => client.listGraphs(),
    dropGraph: () => client.dropGraph(),
    close: () => client.close(),
  };
}

/** How many times each of `values` occurs. */
function tally(values: readonly string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const value of values) out[value] = (out[value] ?? 0) + 1;
  return out;
}

/** A readAll window read: it binds `from` and `to` (FalkorStore.readAll in types.ts). */
const isWindow = (params: Readonly<Record<string, unknown>> | undefined): boolean =>
  typeof params?.['from'] === 'number' && typeof params['to'] === 'number';

describe.skipIf(!available)(
  `FalkorStore under RESULTSET_SIZE ${String(SMALL_CAP)}: what only a server shows (INV-31)`,
  () => {
    let graph: TestGraph;
    let store: FalkorStore;

    beforeEach(async () => {
      graph = await smallCap().openGraph('reply cap');
      await bootstrapSchema(graph.client);
      store = createFalkorStore({ client: graph.client });
      await store.open();
    });

    afterEach(async () => {
      try {
        await graph.client.dropGraph();
      } finally {
        await store.close();
      }
    });

    /** The one count `cypher` answers as `n`, through the test's client (the oracle). */
    const oneCount = async (cypher: string): Promise<number> => {
      const [row] = (await graph.client.roQuery<Rows>(cypher)).data;
      const n = row?.['n'];
      if (typeof n !== 'number') throw new Error(`no count from ${cypher}`);
      return n;
    };
    /** FalkorDB's own count(n) for `label`. */
    const countOf = async (label: NodeLabel): Promise<number> =>
      oneCount(`MATCH (n:\`${label}\`) RETURN count(n) AS n`);
    /** FalkorDB's own count(r) for `type`. */
    const edgesOf = async (type: EdgeType): Promise<number> =>
      oneCount(`MATCH ()-[r:\`${type}\`]->() RETURN count(r) AS n`);
    const writeBig = async (): Promise<void> => {
      await store.write(f.BIG_TREE);
      expect((await store.write(f.writeBig(1))).applied).toBe(true);
    };

    it('the server cuts a reply at 50 rows, and says nothing (the setting every case relies on)', async () => {
      const reply = await graph.client.roQuery('UNWIND range(1, 60) AS i RETURN i');
      expect(reply.data).toHaveLength(SMALL_CAP);
    });

    it.each([
      ['one window', 5000],
      ['windows of 7 internal ids', 7],
    ])(
      "readAll equals FalkorDB's own count(n) per label and count(r) per type (%s)",
      async (_windows, readPageSize) => {
        await writeBig();
        const reader = createFalkorStore({ client: graph.client, readPageSize });
        await reader.open();
        const payload = await reader.readAll();
        const labels: Record<string, number> = {};
        for (const { label } of NODE_LABELS) {
          if (label === 'META_DATA') continue;
          // Sequential reads of one graph; the order does not matter.
          // oxlint-disable-next-line no-await-in-loop
          const held = await countOf(label);
          if (held > 0) labels[label] = held;
        }
        const types: Record<string, number> = {};
        for (const { type } of EDGE_TYPES) {
          // oxlint-disable-next-line no-await-in-loop
          const held = await edgesOf(type);
          if (held > 0) types[type] = held;
        }
        expect(tally(payload.nodes.map((n) => n.type))).toEqual(labels);
        expect(tally(payload.edges.map((x) => x.type ?? ''))).toEqual(types);
        // The fixture crosses the cap many times over: MANY CALLs and their edges in one window.
        expect(labels['CALL']).toBe(f.MANY);
        expect(types['IN_SCOPE']).toBe(f.MANY);
        expect(types['DEFINES']).toBe(f.SOME);
      },
    );

    it('read(): 49 rows come back; 50 rows, or a reply FalkorDB cut, are CAPACITY naming the cap and how to page', async () => {
      expect((await store.read('UNWIND range(1, 49) AS i RETURN i')).data).toHaveLength(49);
      for (const cypher of [
        'UNWIND range(1, 50) AS i RETURN i',
        'UNWIND range(1, 500) AS i RETURN i',
      ]) {
        // oxlint-disable-next-line no-await-in-loop
        const error = await store.read(cypher).catch((e: unknown) => e);
        expect(storeErrorCode(error)).toBe('CAPACITY');
        // The server cut the 500 to 50: what came back is all it can say.
        expect(String(error)).toContain('50 rows came back and RESULTSET_SIZE is 50');
        expect(String(error)).toContain('ORDER BY and SKIP/LIMIT');
      }
      expect((await store.read('UNWIND range(1, 500) AS i RETURN count(i) AS n')).data).toEqual([
        { n: 500 },
      ]);
    });

    it('a window that lost a row: readAll is BACKEND naming the store read and the type, never a short graph (C1)', async () => {
      await writeBig();
      let dropped = false;
      const lossy = createFalkorStore({
        client: withRoQuery(graph.client, async (cypher, params, opts) => {
          const reply = await graph.client.roQuery<Rows>(cypher, params, opts);
          const rows = reply.data[0]?.['rows'];
          if (dropped || !isWindow(params) || !Array.isArray(rows)) return reply;
          const at = rows.findIndex(
            (row: unknown) =>
              typeof row === 'object' && row !== null && Reflect.get(row, 'type') === 'DEFINES',
          );
          if (at < 0) return reply;
          dropped = true;
          return { ...reply, data: [{ ...reply.data[0], rows: rows.toSpliced(at, 1) }] };
        }),
      });
      await lossy.open();
      const error = await lossy.readAll().catch((e: unknown) => e);
      expect(dropped).toBe(true);
      expect(storeErrorCode(error)).toBe('BACKEND');
      expect(String(error)).toContain('FalkorStore.readAll read ');
      expect(String(error)).toContain(
        `(db.meta.stats(), unchanged during the read): DEFINES ${String(f.SOME - 1)} of ${String(f.SOME)}`,
      );
    });

    it("FalkorDB's counts moved during the read (a write landed between windows): BACKEND saying so", async () => {
      await writeBig();
      let wrote = false;
      const racing = createFalkorStore({
        client: withRoQuery(graph.client, async (cypher, params, opts) => {
          if (!wrote && isWindow(params)) {
            wrote = true;
            await graph.client.query("CREATE (:TAG {name: 'late'})");
          }
          return graph.client.roQuery<Rows>(cypher, params, opts);
        }),
        readPageSize: 7,
      });
      await racing.open();
      const error = await racing.readAll().catch((e: unknown) => e);
      expect(wrote).toBe(true);
      expect(storeErrorCode(error)).toBe('BACKEND');
      expect(String(error)).toContain("FalkorDB's counts moved during the read");
    });
  },
);
