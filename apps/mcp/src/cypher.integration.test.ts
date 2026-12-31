// query_cypher against a real FalkorDB (sprint 90j, C-MCP I-32, controller decision 280): the cpg-test
// harness (CPG_TEST_FALKORDB_PORT picks the lane's port, 6385 for lane C), one isolated graph key per
// fixture, the real engine and FalkorStore behind attachGraph (only the open is injected, as
// packages/engine's verify-falkor.integration.test does). Skipped when the harness is down; fails
// instead under CPG_TEST_FALKORDB_REQUIRED=1. The fixture graph is hand-built Cypher below, and every
// expected value is derived from it and the contract, never from running the code.

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createEngine } from '@cpg/engine';
import { isWorkspacePath, makeNodeId } from '@cpg/model';
import { bootstrapSchema, createFalkorStore } from '@cpg/store';
import type { CpgStoreConfig, FalkorGraphClient, FalkorStore, OpenedCpgStore } from '@cpg/store';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  HARNESS_PORT,
  harnessAvailable,
  openTestGraph,
} from '../../../packages/store/test/support/falkordb';
import type { TestGraph } from '../../../packages/store/test/support/falkordb';
import { QUERY_CYPHER_EXAMPLES, queryCypher } from './cypher';
import type { QueryCypherArgs } from './cypher';
import type { Envelope } from './envelope';
import { attachGraph } from './graph-source';
import type { GraphSource } from './graph-source';

// At module load: with CPG_TEST_FALKORDB_REQUIRED=1 and no harness this throws (the suite fails).
const available = harnessAvailable();

const RO_REFUSAL = 'graph.RO_QUERY is to be executed only on read-only queries';

/**
 * The fixture's code: two ready files that import from each other (b.py through a re-export SYMBOL),
 * resolved calls to helper (c3 through a re-export), an ambiguous one (c2), an ambiguous import from
 * a.py of src/m.py, which imports a.py back, and one method's CFG. The ambiguous edges and the
 * re-exports are there so the examples show they keep resolved edges and follow ALIAS_OF.
 */
const CODE = `
CREATE (dir:DIRECTORY {path: 'src'})
CREATE (fa:FILE {path: 'src/a.py', language: 'python', status: 'ready'})
CREATE (fb:FILE {path: 'src/b.py', language: 'python', status: 'ready'})
CREATE (dir)-[:HAS_ENTRY]->(fa)
CREATE (main:METHOD:CPG {id: 'm-main', name: 'main', file: 'src/a.py', range: '1:0-5:0'})
CREATE (helper:METHOD:CPG {id: 'm-helper', name: 'helper', file: 'src/b.py', range: '1:0-2:0'})
CREATE (sa:SYMBOL {fqn: 'a.main'})
CREATE (sb:SYMBOL {fqn: 'b.helper'})
CREATE (main)-[:DEFINES]->(sa)
CREATE (helper)-[:DEFINES]->(sb)
CREATE (c1:CALL:CPG {id: 'c1', file: 'src/a.py', range: '2:4-2:12', name: 'helper'})
CREATE (c1)-[:CALLS {status: 'resolved'}]->(sb)
CREATE (s1:STATEMENT:CPG {id: 's1', file: 'src/a.py', range: '2:4-2:12', statement_type: 'expression'})
CREATE (r1:RETURN:CPG {id: 'r1', file: 'src/a.py', range: '4:4-4:10'})
CREATE (mr:METHOD_RETURN:CPG {id: 'mr-main', file: 'src/a.py', range: '5:0-5:0'})
CREATE (main)-[:CFG]->(s1)
CREATE (s1)-[:CFG]->(r1)
CREATE (r1)-[:CFG]->(mr)
CREATE (ia:IMPORT:CPG {id: 'i-a', file: 'src/a.py', range: '1:0-1:20'})
CREATE (ib:IMPORT:CPG {id: 'i-b', file: 'src/b.py', range: '1:0-1:18'})
CREATE (ia)-[:IMPORTS {status: 'resolved'}]->(sb)
CREATE (spm:SYMBOL {fqn: 'pkg.main'})
CREATE (spm)-[:ALIAS_OF]->(sa)
CREATE (ib)-[:IMPORTS {status: 'resolved'}]->(spm)
CREATE (sp:SYMBOL {fqn: 'pkg.helper'})
CREATE (sp)-[:ALIAS_OF]->(sb)
CREATE (c3:CALL:CPG {id: 'c3', file: 'src/a.py', range: '3:4-3:16', name: 'helper'})
CREATE (c3)-[:CALLS {status: 'resolved'}]->(sp)
CREATE (c2:CALL:CPG {id: 'c2', file: 'src/a.py', range: '3:20-3:28', name: 'helper'})
CREATE (c2)-[:CALLS {status: 'ambiguous'}]->(sb)
CREATE (tm:TYPE_DECL:CPG {id: 't-m', name: 'T', file: 'src/m.py', range: '1:0-1:10'})
CREATE (sm:SYMBOL {fqn: 'm.T'})
CREATE (tm)-[:DEFINES]->(sm)
CREATE (ia2:IMPORT:CPG {id: 'i-a2', file: 'src/a.py', range: '2:0-2:16'})
CREATE (ia2)-[:IMPORTS {status: 'ambiguous'}]->(sm)
CREATE (im:IMPORT:CPG {id: 'i-m', file: 'src/m.py', range: '2:0-2:18'})
CREATE (im)-[:IMPORTS {status: 'resolved'}]->(sa)
`;
/** Files that are not ready: stale, error, unparsed (a language, no status); and one that is no code. */
const DIRTY = `
CREATE (:FILE {path: 'src/c.py', language: 'python', status: 'stale', stale_reason: 'dependency-changed'})
CREATE (:FILE {path: 'src/d.py', language: 'python', status: 'error', error_reason: 'parse-failed'})
CREATE (:FILE {path: 'src/e.py', language: 'python'})
CREATE (:FILE {path: 'notes.txt'})
`;

function fileId(path: string): string {
  if (!isWorkspacePath(path)) throw new Error(`not a WorkspacePath: ${path}`);
  return makeNodeId({ form: 'file', path });
}
function directoryId(path: string): string {
  if (!isWorkspacePath(path)) throw new Error(`not a WorkspacePath: ${path}`);
  return makeNodeId({ form: 'directory', path });
}

/** The graph's client, except close: sessions come and go, the test graph closes it once. */
function sharedClient(client: FalkorGraphClient): FalkorGraphClient {
  return {
    graphName: client.graphName,
    query: (cypher, params, opts) => client.query(cypher, params, opts),
    roQuery: (cypher, params, opts) => client.roQuery(cypher, params, opts),
    raw: (args) => client.raw(args),
    listGraphs: () => client.listGraphs(),
    dropGraph: () => client.dropGraph(),
    close: () => Promise.resolve(),
  };
}

interface Fixture {
  readonly graph: TestGraph;
  readonly source: GraphSource;
  readonly dir: string;
}

/** A bootstrapped test graph holding `cypher`, and a ready falkor GraphSource on it. */
async function fixture(label: string, cypher: string): Promise<Fixture> {
  const graph = await openTestGraph(label);
  await bootstrapSchema(graph.client);
  await graph.client.query(cypher);
  // As the end of an index leaves it (sprint 15D): the engine reads no graph before that.
  await graph.client.query('MATCH (m:META_DATA) SET m.unfinished = false');
  const client = sharedClient(graph.client);
  const openFalkor = async (config: CpgStoreConfig): Promise<OpenedCpgStore> => {
    const store = createFalkorStore({ client, queryTimeoutMs: config.queryTimeoutMs });
    await store.open();
    return {
      store,
      bootstrapReport: undefined,
      endpoint: { host: '127.0.0.1', port: HARNESS_PORT },
      close: () => store.close(),
    };
  };
  const dir = await mkdtemp(join(tmpdir(), 'cpg-mcp-cypher-'));
  await mkdir(join(dir, '.git'));
  const ws = join(dir, 'ws');
  await mkdir(ws);
  await writeFile(
    join(ws, 'cpg.config.yaml'),
    `version: 1\nconsumers:\n  store: falkor\nstore:\n  falkor:\n    host: 127.0.0.1\n    port: ${HARNESS_PORT}\n    graph: ${graph.key}\n`,
  );
  const source = attachGraph({
    workspace: ws,
    configFile: undefined,
    version: '0.0.0',
    createEngine: (config) => createEngine(config, { openFalkor }),
    log: () => {},
    now: () => 1,
  });
  for (let i = 0; i < 200 && source.status().state !== 'ready'; i++) {
    if (source.status().state === 'error')
      throw new Error(`attach failed: ${source.status().error ?? ''}`);
    // oxlint-disable-next-line no-await-in-loop -- polling until the session opens
    await new Promise((r) => setTimeout(r, 25));
  }
  if (source.status().state !== 'ready') throw new Error('the falkor source never became ready');
  return { graph, source, dir };
}

async function dispose(f: Fixture | undefined): Promise<void> {
  if (f === undefined) return;
  await f.source.close();
  await f.graph.close();
  await rm(f.dir, { recursive: true, force: true });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function resultOf(envelope: Envelope): Record<string, unknown> {
  if (!isRecord(envelope.result)) throw new Error(`no result: ${JSON.stringify(envelope)}`);
  return envelope.result;
}
function rowsOf(envelope: Envelope): unknown[][] {
  const rows = resultOf(envelope)['rows'];
  if (!Array.isArray(rows)) throw new Error('rows is not an array');
  return rows.map((r) => (Array.isArray(r) ? r : []));
}

describe.skipIf(!available)(
  'query_cypher on FalkorDB: a graph with files that are not ready',
  () => {
    let f: Fixture | undefined;
    beforeAll(async () => {
      f = await fixture('mcp cypher dirty', CODE + DIRTY);
    }, 60_000);
    afterAll(async () => {
      await dispose(f);
    });
    const ask = (query: string, more: Omit<QueryCypherArgs, 'query'> = {}): Promise<Envelope> => {
      if (f === undefined) throw new Error('no fixture');
      return queryCypher(f.source, { query, ...more });
    };

    it('says how far the graph can be trusted: 3 not ready (stale, error, unparsed), 1 stale, 1 error', async () => {
      const envelope = await ask('MATCH (m:METHOD) RETURN m.id AS id ORDER BY id');
      expect(envelope).toMatchObject({
        status: 'ready',
        partial: true,
        stale_nodes: [],
        truncated: false,
        cursor: null,
        not_ready: { code_files: 3 },
      });
      expect(resultOf(envelope)).toMatchObject({
        columns: ['id'],
        rows: [['m-helper'], ['m-main']],
        row_count: 2,
        returned: 2,
        trust: {
          state: 'ready',
          generation: 1,
          counted: 'before-and-after',
          code_files_not_ready: 3,
          stale_files: 1,
          error_files: 1,
        },
      });
    });

    it.each([
      'CREATE (:X)',
      'MERGE (:X {a: 1})',
      "MATCH (n:FILE) SET n.status = 'ready'",
      'MATCH (n:FILE) DETACH DELETE n',
    ])(
      'refuses a write by FalkorDB (%s): query-rejected with its message, and the graph is unchanged',
      async (query) => {
        const envelope = await ask(query);
        expect(envelope).toMatchObject({ result: null, error: { code: 'query-rejected' } });
        expect(envelope.error?.message).toContain(RO_REFUSAL);
        const after = await ask(
          "MATCH (n:FILE) RETURN count(n) AS files, sum(CASE WHEN n.status = 'ready' THEN 1 ELSE 0 END) AS ready",
        );
        expect(rowsOf(after)).toStrictEqual([[6, 2]]);
        expect(rowsOf(await ask('MATCH (x:X) RETURN count(x) AS n'))).toStrictEqual([[0]]);
      },
    );

    it("a syntax error is query-rejected with FalkorDB's message, never an empty result", async () => {
      const envelope = await ask('MATCH (n RETURN n');
      expect(envelope).toMatchObject({ result: null, error: { code: 'query-rejected' } });
      expect(envelope.error?.message.length).toBeGreaterThan(0);
      expect(envelope.error?.message).not.toContain(RO_REFUSAL);
    });

    it('a query past timeout_ms is query-timeout', async () => {
      const envelope = await ask('UNWIND range(1, 100000000) AS x RETURN count(x) AS n', {
        timeout_ms: 1,
      });
      expect(envelope).toMatchObject({ result: null, error: { code: 'query-timeout' } });
    });

    it('params arrive as values, never as query text', async () => {
      const s = 'a"b\\c\' RETURN 1 // $n';
      const envelope = await ask('RETURN $s AS s, $n AS n, $d AS d, $b AS b, $z AS z, $l AS l', {
        params: { s, n: 42, d: -1.5, b: true, z: null, l: [1, 'x', false, null] },
      });
      expect(resultOf(envelope)).toMatchObject({
        columns: ['s', 'n', 'd', 'b', 'z', 'l'],
        rows: [[s, 42, -1.5, true, null, [1, 'x', false, null]]],
      });
    });

    it('a param in a MATCH selects by value', async () => {
      const envelope = await ask('MATCH (f:FILE {path: $p}) RETURN f.status AS status', {
        params: { p: 'src/c.py' },
      });
      expect(rowsOf(envelope)).toStrictEqual([['stale']]);
    });

    it('a FILE and a DIRECTORY node carry the CPG ids makeNodeId gives', async () => {
      const envelope = await ask('MATCH (d:DIRECTORY)-[:HAS_ENTRY]->(f:FILE) RETURN d, f');
      expect(JSON.stringify(rowsOf(envelope))).toBe(
        JSON.stringify([
          [
            {
              kind: 'node',
              id: directoryId('src'),
              labels: ['DIRECTORY'],
              properties: { path: 'src' },
            },
            {
              kind: 'node',
              id: fileId('src/a.py'),
              labels: ['FILE'],
              properties: { language: 'python', path: 'src/a.py', status: 'ready' },
            },
          ],
        ]),
      );
    });

    it('a co-labelled node carries its id, its labels sorted', async () => {
      const envelope = await ask("MATCH (c:CALL {id: 'c1'}) RETURN c");
      expect(rowsOf(envelope)).toStrictEqual([
        [
          {
            kind: 'node',
            id: 'c1',
            labels: ['CALL', 'CPG'],
            properties: { file: 'src/a.py', id: 'c1', name: 'helper', range: '2:4-2:12' },
          },
        ],
      ]);
    });

    it('META_DATA has no key: id null', async () => {
      const envelope = await ask('MATCH (m:META_DATA) RETURN m');
      expect(rowsOf(envelope)).toHaveLength(1);
      expect(rowsOf(envelope)[0]?.[0]).toMatchObject({
        kind: 'node',
        id: null,
        labels: ['META_DATA'],
      });
    });

    it('an edge with its endpoints in the result: their CPG ids', async () => {
      const envelope = await ask("MATCH (c:CALL {id: 'c1'})-[r:CALLS]->(s:SYMBOL) RETURN c, r, s");
      expect(rowsOf(envelope)[0]?.[1]).toStrictEqual({
        kind: 'edge',
        type: 'CALLS',
        from: 'c1',
        to: 'b.helper',
        falkor_internal_from: null,
        falkor_internal_to: null,
        properties: { status: 'resolved' },
      });
    });

    it('an endpoint returned only as a property is not in the result: null, its internal id beside it', async () => {
      const envelope = await ask(
        "MATCH (c:CALL {id: 'c1'})-[r:CALLS]->(s:SYMBOL) RETURN c.id AS c, r, s",
      );
      expect(rowsOf(envelope)[0]?.[1]).toMatchObject({
        from: null,
        to: 'b.helper',
        falkor_internal_from: expect.any(Number),
        falkor_internal_to: null,
      });
    });

    it("an edge alone: from and to null, FalkorDB's internal ids beside them", async () => {
      const envelope = await ask("MATCH (:CALL {id: 'c1'})-[r:CALLS]->(:SYMBOL) RETURN r");
      const e = rowsOf(envelope)[0]?.[0];
      expect(e).toMatchObject({ kind: 'edge', type: 'CALLS', from: null, to: null });
      expect(isRecord(e) && typeof e['falkor_internal_from']).toBe('number');
      expect(isRecord(e) && typeof e['falkor_internal_to']).toBe('number');
    });

    it('a map and a list, keys in code-unit order', async () => {
      const envelope = await ask("RETURN {b: 1, a: [1, 'x'], B: null} AS m");
      expect(JSON.stringify(rowsOf(envelope))).toBe('[[{"B":null,"a":[1,"x"],"b":1}]]');
    });

    it('cuts rows at the token budget, in order, with no cursor', async () => {
      // Row [i, 40 x's] is i's digits + 45 characters: 12 tokens up to i = 999, 13 after. 9 + 90 rows
      // take 1188; 567 three-digit rows more take 6804 (7992); the next would make 8004 > 8000: 666 rows.
      const pad = 'x'.repeat(40);
      const envelope = await ask('UNWIND range(1, 3000) AS i RETURN i, $pad AS pad', {
        params: { pad },
      });
      expect(envelope).toMatchObject({ truncated: true, cursor: null });
      expect(resultOf(envelope)).toMatchObject({ row_count: 3000, returned: 666 });
      const rows = rowsOf(envelope);
      expect(rows[0]).toStrictEqual([1, pad]);
      expect(rows.at(-1)).toStrictEqual([666, pad]);
    });

    describe('the description examples, each with a non-empty answer', () => {
      const [calls, cfg, cycle] = QUERY_CYPHER_EXAMPLES;

      it('the resolved call sites of helper, c1 directly and c3 through pkg.helper, never the ambiguous c2', async () => {
        if (calls === undefined) throw new Error('no example');
        const envelope = await ask(calls.query, { params: calls.params });
        expect(resultOf(envelope)).toMatchObject({ columns: ['p'], row_count: 2 });
        const helperNode = {
          kind: 'node',
          id: 'm-helper',
          labels: ['CPG', 'METHOD'],
          properties: { file: 'src/b.py', id: 'm-helper', name: 'helper', range: '1:0-2:0' },
        };
        const bHelper = {
          kind: 'node',
          id: 'b.helper',
          labels: ['SYMBOL'],
          properties: { fqn: 'b.helper' },
        };
        const defines = {
          kind: 'edge',
          type: 'DEFINES',
          from: 'm-helper',
          to: 'b.helper',
          falkor_internal_from: null,
          falkor_internal_to: null,
          properties: {},
        };
        const rows = rowsOf(envelope);
        expect(rows).toStrictEqual([
          [
            {
              kind: 'path',
              nodes: [
                {
                  kind: 'node',
                  id: 'c1',
                  labels: ['CALL', 'CPG'],
                  properties: { file: 'src/a.py', id: 'c1', name: 'helper', range: '2:4-2:12' },
                },
                bHelper,
                helperNode,
              ],
              edges: [
                {
                  kind: 'edge',
                  type: 'CALLS',
                  from: 'c1',
                  to: 'b.helper',
                  falkor_internal_from: null,
                  falkor_internal_to: null,
                  properties: { status: 'resolved' },
                },
                defines,
              ],
            },
          ],
          [
            {
              kind: 'path',
              nodes: [
                {
                  kind: 'node',
                  id: 'c3',
                  labels: ['CALL', 'CPG'],
                  properties: { file: 'src/a.py', id: 'c3', name: 'helper', range: '3:4-3:16' },
                },
                {
                  kind: 'node',
                  id: 'pkg.helper',
                  labels: ['SYMBOL'],
                  properties: { fqn: 'pkg.helper' },
                },
                bHelper,
                helperNode,
              ],
              edges: [
                {
                  kind: 'edge',
                  type: 'CALLS',
                  from: 'c3',
                  to: 'pkg.helper',
                  falkor_internal_from: null,
                  falkor_internal_to: null,
                  properties: { status: 'resolved' },
                },
                {
                  kind: 'edge',
                  type: 'ALIAS_OF',
                  from: 'pkg.helper',
                  to: 'b.helper',
                  falkor_internal_from: null,
                  falkor_internal_to: null,
                  properties: {},
                },
                defines,
              ],
            },
          ],
        ]);
        expect(JSON.stringify(Array.isArray(rows) ? rows[0] : null)).toMatch(
          /^\[\{"kind":"path","nodes":/,
        );
      });

      it("main's control flow from its entry: the statement, the return, the method return, by id", async () => {
        if (cfg === undefined) throw new Error('no example');
        const envelope = await ask(cfg.query, { params: cfg.params });
        expect(resultOf(envelope)).toMatchObject({
          columns: ['id', 'label', 'range'],
          rows: [
            ['mr-main', 'METHOD_RETURN', '5:0-5:0'],
            ['r1', 'RETURN', '4:4-4:10'],
            ['s1', 'STATEMENT', '2:4-2:12'],
          ],
        });
      });

      it('src/a.py and src/b.py import from each other (b.py through pkg.main); src/m.py only by an ambiguous edge, so not', async () => {
        if (cycle === undefined) throw new Error('no example');
        const envelope = await ask(cycle.query, { params: cycle.params });
        expect(resultOf(envelope)).toMatchObject({
          columns: ['a', 'b'],
          rows: [['src/a.py', 'src/b.py']],
        });
      });
    });
  },
);

describe.skipIf(!available)('query_cypher on FalkorDB: every code file ready', () => {
  let f: Fixture | undefined;
  beforeAll(async () => {
    f = await fixture('mcp cypher clean', CODE);
  }, 60_000);
  afterAll(async () => {
    await dispose(f);
  });

  it('is not partial, carries no not_ready, and counts zero', async () => {
    if (f === undefined) throw new Error('no fixture');
    const envelope = await queryCypher(f.source, {
      query: 'MATCH (f:FILE) RETURN f.path AS path ORDER BY path',
    });
    expect(envelope).toStrictEqual({
      status: 'ready',
      partial: false,
      stale_nodes: [],
      truncated: false,
      cursor: null,
      result: {
        columns: ['path'],
        rows: [['src/a.py'], ['src/b.py']],
        row_count: 2,
        returned: 2,
        elapsed_ms: expect.any(Number),
        trust: {
          state: 'ready',
          generation: 1,
          counted: 'before-and-after',
          // Bootstrap made the graph with write_seq 0, and the fixture's raw Cypher is no store write.
          write_seq: { before: 0, after: 0 },
          created_at: expect.any(String),
          code_files_not_ready: 0,
          stale_files: 0,
          error_files: 0,
        },
      },
    });
  });
});

// Sprint 90l (controller decision 284; C-STORE INV-28): the write counter read around the query, and
// the reply's header columns (89e). Each case opens its own graph: they write to it.

/** `source` with `between` run once, right after the query `query` resolves (before the last reads). */
function writingAfter(
  source: GraphSource,
  query: string,
  between: () => Promise<void>,
): GraphSource {
  let done = false;
  return {
    status: () => source.status(),
    read: () => source.read(),
    analyzeConfig: () => null,
    close: () => source.close(),
    query: async (cypher, timeoutMs, params) => {
      const answer = await source.query(cypher, timeoutMs, params);
      if (cypher === query && !done) {
        done = true;
        await between();
      }
      return answer;
    },
  };
}

/** A FalkorStore on the test graph's own connection (closing it leaves the connection). */
async function storeOn(graph: TestGraph): Promise<FalkorStore> {
  const store = createFalkorStore({ client: sharedClient(graph.client) });
  await store.open();
  return store;
}

describe.skipIf(!available)(
  'query_cypher on FalkorDB: the write counter and the columns (sprint 90l)',
  () => {
    let f: Fixture | undefined;
    afterEach(async () => {
      await dispose(f);
      f = undefined;
    });
    const QUERY = 'MATCH (m:METHOD) RETURN m.id AS id ORDER BY id';

    it('a store write between the reads that touches no FILE row: changed-during-query, partial', async () => {
      f = await fixture('mcp cypher counter write', CODE);
      const graph = f.graph;
      const store = await storeOn(graph);
      const source = writingAfter(f.source, QUERY, async () => {
        await store.write({ kind: 'merge-singleton', metadata: { overlays: ['x'] } });
      });
      const envelope = await queryCypher(source, { query: QUERY });
      await store.close();
      expect(envelope.partial).toBe(true);
      expect(rowsOf(envelope)).toStrictEqual([['m-helper'], ['m-main']]);
      expect(resultOf(envelope)['trust']).toMatchObject({
        generation: 1,
        counted: 'changed-during-query',
        write_seq: { before: 0, after: 1 },
        code_files_not_ready: 0,
      });
    });

    it('the same write before the query, none between: before-and-after at the new count', async () => {
      f = await fixture('mcp cypher counter settled', CODE);
      const store = await storeOn(f.graph);
      await store.write({ kind: 'merge-singleton', metadata: { overlays: ['x'] } });
      await store.close();
      const envelope = await queryCypher(f.source, { query: QUERY });
      expect(envelope.partial).toBe(false);
      expect(resultOf(envelope)['trust']).toMatchObject({
        counted: 'before-and-after',
        write_seq: { before: 1, after: 1 },
      });
    });

    it('GRAPH.DELETE and a fresh bootstrap between the reads (write_seq 0 again, the same FILE rows): changed', async () => {
      f = await fixture('mcp cypher counter rebuilt', CODE);
      const graph = f.graph;
      const before = await graph.client.roQuery<{ created_at?: unknown }>(
        'MATCH (m:META_DATA) RETURN m.created_at AS created_at',
      );
      const source = writingAfter(f.source, QUERY, async () => {
        await graph.client.dropGraph();
        // created_at is an ISO time to the millisecond: let one pass so the new graph's differs.
        await new Promise((r) => setTimeout(r, 5));
        // The CODE write makes the key again; bootstrap then creates META_DATA anew (write_seq 0).
        await graph.client.query(CODE);
        await bootstrapSchema(graph.client);
        await graph.client.query('MATCH (m:META_DATA) SET m.unfinished = false');
      });
      const envelope = await queryCypher(source, { query: QUERY });
      expect(envelope.partial).toBe(true);
      const trust = resultOf(envelope)['trust'];
      expect(trust).toMatchObject({
        counted: 'changed-during-query',
        write_seq: { before: 0, after: 0 },
        created_at: expect.any(String),
      });
      expect(isRecord(trust) ? trust['created_at'] : undefined).not.toBe(
        before.data?.[0]?.['created_at'],
      );
    });

    // Sprint 15D (C1.7): the engine reads no graph an index has not finished. Before it, the first of these
    // two was answered, as partial with no-write-counter.
    it.each([
      ['with no META_DATA (no bootstrap)', 'DELETE m'],
      ['whose index was stopped', 'SET m.unfinished = true'],
    ])(
      'a graph %s: read-failed, no rows, and it says the graph is not whole',
      async (_which, change) => {
        f = await fixture('mcp cypher counter none', CODE);
        await f.graph.client.query(`MATCH (m:META_DATA) ${change}`);
        const envelope = await queryCypher(f.source, { query: QUERY });
        expect(envelope).toMatchObject({ partial: true, result: null });
        expect(envelope.error).toMatchObject({
          code: 'read-failed',
          message: expect.stringContaining('not whole'),
        });
      },
    );

    it('an empty result still names its columns, in the query order', async () => {
      f = await fixture('mcp cypher columns empty', CODE);
      const envelope = await queryCypher(f.source, {
        query: "MATCH (m:METHOD {id: 'none'}) RETURN m.name AS zeta, m.id AS alpha",
      });
      expect(resultOf(envelope)).toMatchObject({
        columns: ['zeta', 'alpha'],
        rows: [],
        row_count: 0,
      });
    });

    it('aliases that read as array indexes keep their place in the header order', async () => {
      f = await fixture('mcp cypher columns numeric', CODE);
      const envelope = await queryCypher(f.source, {
        query: 'RETURN 7 AS b, 8 AS `1`, 9 AS a, 10 AS `0`',
      });
      expect(resultOf(envelope)).toMatchObject({
        columns: ['b', '1', 'a', '0'],
        rows: [[7, 8, 9, 10]],
      });
    });
  },
);
