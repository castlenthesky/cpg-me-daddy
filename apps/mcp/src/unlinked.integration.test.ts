// Issue 127 on a real FalkorDB: what an agent reads in a query_cypher answer built on call edges, over a
// graph the engine indexed. Every count is read off TREE by hand. The edge is asked for by name, without
// one and along a path, as an agent may; the listing query is run exactly as the answer gives it.
import { rm } from 'node:fs/promises';
import { createEngine, type EngineDeps } from '@cpg/engine';
import { bootstrapSchema, createFalkorStore, type FalkorGraphClient } from '@cpg/store';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { describe, expect, it, onTestFinished } from 'vitest';
import { put, treeIn } from '../../../packages/engine/test/support/verify-cases';
import {
  HARNESS_PORT,
  harnessAvailable,
  openTestGraph,
} from '../../../packages/store/test/support/falkordb';
import { attachGraph } from './graph-source';
import { buildServer } from './server';

// At module load: with CPG_TEST_FALKORDB_REQUIRED=1 and no harness this throws (the suite fails).
const available = harnessAvailable();

/** Linked: new Box() and b.open(). Nobody knows what x is, and nothing defines missing. */
const TREE = {
  'box.js': [
    'export class Box { open() {} }',
    'export function direct() { const b = new Box(); b.open(); }',
    'export function loose(x) { x.open(); x.shut(); }',
    'export function gone() { missing(); }',
    '',
  ].join('\n'),
  // readFileSync is known to be outside: external, never a call that may be missed.
  'read.js':
    "import { readFileSync } from 'node:fs';\nexport const read = () => readFileSync('x');\n",
};
const COUNTED = {
  total: 3,
  by_reason: { 'no-definition': 1, 'receiver-unknown': 2 },
  external: 1,
  of_calls: 6,
};
/** x.shut() and missing() are gone, and gone() now calls direct(), which is linked. */
const EDITED = {
  'box.js': [
    'export class Box { open() {} }',
    'export function direct() { const b = new Box(); b.open(); }',
    'export function loose(x) { x.open(); }',
    'export function gone() { direct(); }',
    '',
  ].join('\n'),
};
const COUNTED_AFTER = {
  total: 1,
  by_reason: { 'receiver-unknown': 1 },
  external: 1,
  of_calls: 5,
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const at = (value: unknown, ...path: readonly string[]): unknown =>
  path.reduce((v, key) => (isRecord(v) ? v[key] : undefined), value);

/** The graph's client, except close: sessions come and go, the test graph closes it once. */
const sharedClient = (client: FalkorGraphClient): FalkorGraphClient => ({
  graphName: client.graphName,
  query: (cypher, params, opts) => client.query(cypher, params, opts),
  roQuery: (cypher, params, opts) => client.roQuery(cypher, params, opts),
  raw: (args) => client.raw(args),
  listGraphs: () => client.listGraphs(),
  dropGraph: () => client.dropGraph(),
  close: () => Promise.resolve(),
});

/** A workspace of `files` with its own graph: index it, and ask the MCP server about it. */
async function world(files: Readonly<Record<string, string>>) {
  const graph = await openTestGraph('mcp unlinked calls');
  onTestFinished(() => graph.close());
  await bootstrapSchema(graph.client);
  const roots: string[] = [];
  onTestFinished(async () => {
    await Promise.all(roots.map((r) => rm(r, { recursive: true, force: true })));
  });
  const root = await treeIn(roots, {
    ...files,
    'cpg.config.yaml': `version: 1\nconsumers:\n  store: falkor\nstore:\n  falkor:\n    host: 127.0.0.1\n    port: ${String(HARNESS_PORT)}\n    graph: ${graph.key}\n`,
  });
  const openFalkor: NonNullable<EngineDeps['openFalkor']> = async ({ queryTimeoutMs }) => {
    const store = createFalkorStore({ client: sharedClient(graph.client), queryTimeoutMs });
    await store.open();
    return {
      store,
      bootstrapReport: undefined,
      endpoint: { host: '127.0.0.1', port: HARNESS_PORT },
      close: () => store.close(),
    };
  };
  async function index(): Promise<void> {
    const engine = createEngine(
      {
        version: '0',
        consumers: { inspect: false, store: 'falkor', vscode: false },
        store: { mode: 'remote', queryTimeoutMs: 30_000, maxRowsPerFile: 400_000 },
      },
      { openFalkor },
    );
    const session = await engine.connect(
      { host: '127.0.0.1', port: HARNESS_PORT, graph: graph.key },
      { readOnly: false },
    );
    const { signal } = new AbortController();
    await engine.index({ config: { root }, session, resumeFrom: null }, () => {}, signal);
    await session.close();
  }
  await index();
  const source = attachGraph({
    workspace: root,
    configFile: undefined,
    version: '0',
    createEngine: (config) => createEngine(config, { openFalkor }),
    log: () => {},
    now: () => 1,
  });
  onTestFinished(() => source.close());
  await expect.poll(() => source.status().state, { timeout: 20_000 }).toBe('ready');
  const client = new Client({ name: 'test', version: '0' });
  const [near, far] = InMemoryTransport.createLinkedPair();
  await Promise.all([buildServer(source, '0').connect(far), client.connect(near)]);
  async function ask(name: string, args: Record<string, unknown>): Promise<unknown> {
    const { content } = await client.callTool({ name, arguments: args });
    const [first] = content;
    return first?.type === 'text' ? JSON.parse(first.text) : undefined;
  }
  const query = (text: string, params: Record<string, unknown> = {}): Promise<unknown> =>
    ask('query_cypher', { query: text, params });
  return { root, index, ask, query };
}

describe.skipIf(!available)(
  'the calls with no link, on a graph the engine indexed in FalkorDB (issue 127)',
  { timeout: 60_000 },
  () => {
    it('every way to read call edges is told of them, and the listing query lists them', async () => {
      const w = await world(TREE);
      for (const text of [
        'MATCH (c:CALL)-[:CALLS]->(s:SYMBOL) RETURN c.range, s.fqn',
        'MATCH (c:CALL)-[r]->(s) RETURN type(r), count(s)',
        'MATCH (c:CALL)-->(s) RETURN count(s)',
        'MATCH p = (c:CALL)-[*1..2]->(s) RETURN count(p)',
        'MATCH (c:CALL)-/* any */[r]->(s) RETURN count(s)',
        'MATCH (c:CALL) WHERE NOT (c)-[:CALLS]->() RETURN count(c)',
        'MATCH (s:SYMBOL) WHERE indegree(s) = 0 RETURN s.fqn',
        'MATCH (m)-[:REFERENCES]->(s) RETURN s.fqn',
        "MATCH (c:CALL)-[:CALLS]->(s {fqn: 'no such symbol'}) RETURN c",
      ]) {
        // oxlint-disable-next-line no-await-in-loop -- one question after the other
        const answer = await w.query(text);
        expect([text, at(answer, 'partial'), at(answer, 'error')]).toEqual([
          text,
          false,
          undefined,
        ]);
        expect([text, at(answer, 'result', 'trust', 'unlinked_calls')]).toMatchObject([
          text,
          COUNTED,
        ]);
      }
      const other = await w.query('MATCH (m:METHOD)-[:DEFINES]->(s) RETURN count(s)');
      expect(at(other, 'result', 'trust')).toMatchObject({ state: 'ready' });
      expect(at(other, 'result', 'trust')).not.toHaveProperty('unlinked_calls');

      const told = await w.query('MATCH (c:CALL)-[:CALLS]->(s) RETURN count(c)');
      const listing = at(told, 'result', 'trust', 'unlinked_calls', 'list_by_name');
      const range = (line: number, text: string): string => {
        const column = TREE['box.js'].split('\n')[line - 1]?.indexOf(text) ?? -1;
        return `${String(line)}:${String(column)}-${String(line)}:${String(column + text.length)}`;
      };
      const listed = async (name: string): Promise<unknown> =>
        at(await w.query(String(listing), { name }), 'result', 'rows');
      // b.open() on line 2 has the name too, and a link: it is not listed.
      expect(await listed('open')).toEqual([
        ['box.js', range(3, 'x.open()'), 'x', 'receiver-unknown'],
      ]);
      expect(await listed('missing')).toEqual([
        ['box.js', range(4, 'missing()'), null, 'no-definition'],
      ]);
      expect(await listed('readFileSync')).toEqual([]);
    });

    it('graph_status gives the same counts, and both move with an edit that is indexed again', async () => {
      const w = await world(TREE);
      const counts = async (): Promise<unknown[]> => [
        at(await w.ask('graph_status', {}), 'result', 'counts', 'unlinked_calls'),
        at(
          await w.query('MATCH ()-[r:CALLS]->() RETURN count(r)'),
          'result',
          'trust',
          'unlinked_calls',
        ),
      ];
      expect(await counts()).toMatchObject([COUNTED, COUNTED]);
      await put(w.root, EDITED);
      await w.index();
      expect(await counts()).toMatchObject([COUNTED_AFTER, COUNTED_AFTER]);
    });

    it('an empty graph has zero calls, and says so', async () => {
      const w = await world({});
      const none = { total: 0, by_reason: {}, external: 0, of_calls: 0 };
      const answer = await w.query('MATCH (c:CALL)-[r]->(s) RETURN count(r) AS n');
      expect(at(answer, 'result', 'rows')).toEqual([[0]]);
      expect(at(answer, 'result', 'trust', 'unlinked_calls')).toMatchObject(none);
      expect(
        at(await w.ask('graph_status', {}), 'result', 'counts', 'unlinked_calls'),
      ).toStrictEqual(none);
    });
  },
);
