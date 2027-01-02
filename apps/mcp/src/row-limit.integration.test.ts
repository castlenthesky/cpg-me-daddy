// Issue 113, through the MCP tools on a real FalkorDB: big.js calls and imports lib.ts, and only its links
// put it over `store.falkor.max_rows_per_file`, so the graph holds it without them, stale. No tool can find
// what was not written, so no answer that misses it may look whole: each is asked about a function big.js
// reaches, never about big.js, and must be partial and say why. The same tree under no limit answers whole,
// with big.js in it: what is missing is what the limit took. An index and a watch leave the same graph.
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { createEngine, type CpgEngine, type EngineDeps } from '@cpg/engine';
import { bootstrapSchema, createFalkorStore, type FalkorGraphClient } from '@cpg/store';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { describe, expect, it, onTestFinished } from 'vitest';
import { firingBackend } from '../../../packages/engine/test/support/index-removal-cases';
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

const UNLIMITED = 10_000_000;
const KEY = 'store.falkor.max_rows_per_file';
const CALLS = 50;
/** big.js alone reaches g, and calls it by another name, so no call of g can be found by its name. */
const TREE = {
  'lib.ts': 'export function f() {}\nexport function g() {}\n',
  'big.js': `import { f, g as other } from './lib';\nexport function big() {\n${'  f();\n'.repeat(CALLS)}  other();\n}\n`,
  'few.ts': "import { f } from './lib';\nexport function few() {\n  f();\n}\n",
  'top.ts': "import { big } from './big';\nexport function top() {\n  big();\n}\n",
};

const G = '`lib.ts`/g().';
const BIG = '`big.js`/big().';
const TOP = '`top.ts`/top().';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const rowsIn = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.filter(isRecord) : [];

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

/** A new graph: an index and a watch that write it under a limit, and clients of the MCP server on it. */
async function world() {
  const graph = await openTestGraph('mcp row limit');
  onTestFinished(() => graph.close());
  await bootstrapSchema(graph.client);
  const roots: string[] = [];
  onTestFinished(async () => {
    await Promise.all(roots.map((r) => rm(r, { recursive: true, force: true })));
  });
  const root = await treeIn(roots, {
    ...TREE,
    'cpg.config.yaml': `version: 1\nconsumers:\n  store: falkor\nstore:\n  falkor:\n    host: 127.0.0.1\n    port: ${String(HARNESS_PORT)}\n    graph: ${graph.key}\n`,
  });
  /** Each replace-file's rows, the last of a file. */
  const rows = new Map<string, number>();
  const openFalkor: NonNullable<EngineDeps['openFalkor']> = async ({
    queryTimeoutMs,
    maxRowsPerFile,
  }) => {
    const store = createFalkorStore({
      client: sharedClient(graph.client),
      queryTimeoutMs,
      maxRowsPerStatement: maxRowsPerFile,
    });
    await store.open();
    return {
      store: {
        ...store,
        async write(op) {
          if (op.kind === 'replace-file') rows.set(op.file, op.nodes.length + op.edges.length);
          return store.write(op);
        },
      },
      bootstrapReport: undefined,
      endpoint: { host: '127.0.0.1', port: HARNESS_PORT },
      close: () => store.close(),
    };
  };
  const target = { host: '127.0.0.1', port: HARNESS_PORT, graph: graph.key };
  const engineAt = (maxRowsPerFile: number, deps: EngineDeps = {}): CpgEngine =>
    createEngine(
      {
        version: '0',
        consumers: { inspect: false, store: 'falkor', vscode: false },
        store: { mode: 'remote', queryTimeoutMs: 30_000, maxRowsPerFile },
      },
      { openFalkor, ...deps },
    );
  async function index(maxRowsPerFile: number): Promise<void> {
    const engine = engineAt(maxRowsPerFile);
    const session = await engine.connect(target, { readOnly: false });
    const { signal } = new AbortController();
    await engine.index({ config: { root }, session, resumeFrom: null }, () => {}, signal);
    await session.close();
  }
  const statusOfBig = async (): Promise<unknown> =>
    (
      await graph.client.roQuery<{ status: string }>(
        "MATCH (f:FILE {path: 'big.js'}) RETURN f.status AS status",
      )
    ).data[0]?.status;
  /** A watch under the limit that finds lib.ts without g, and then sees it saved with g. */
  async function watchBringsG(maxRowsPerFile: number): Promise<void> {
    await put(root, { 'lib.ts': 'export function f() {}\n' });
    const watchBackend = firingBackend();
    const engine = engineAt(maxRowsPerFile, { watchBackend });
    const session = await engine.connect(target, { readOnly: false });
    const controller = new AbortController();
    let isReady = false;
    const done = engine.watch(
      { config: { root, trailingMs: 5, ceilingMs: 50 }, session },
      ({ kind }) => void (isReady ||= kind === 'ready'),
      controller.signal,
    );
    await expect.poll(() => isReady, { timeout: 20_000 }).toBe(true);
    expect(await statusOfBig()).toBe('ready');
    await put(root, { 'lib.ts': TREE['lib.ts'] });
    watchBackend.fire({
      kind: 'changed',
      path: join(root, 'lib.ts'),
      entry: 'file',
      observedAt: Date.now(),
    });
    await expect.poll(statusOfBig, { timeout: 20_000 }).toBe('stale');
    controller.abort();
    await done;
    await session.close();
  }
  async function client(): Promise<Client> {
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
    const made = new Client({ name: 'test', version: '0' });
    const [near, far] = InMemoryTransport.createLinkedPair();
    await Promise.all([buildServer(source, '0').connect(far), made.connect(near)]);
    return made;
  }
  return { rows, index, watchBringsG, client };
}

/** What a tool answers, as the agent that calls it reads it. */
async function ask(client: Client, name: string, args: Record<string, unknown>) {
  const { content } = await client.callTool({ name, arguments: args });
  const [first] = content;
  const envelope: unknown = first?.type === 'text' ? JSON.parse(first.text) : undefined;
  if (!isRecord(envelope)) throw new Error(`${name}: no envelope`);
  return { envelope, result: isRecord(envelope['result']) ? envelope['result'] : {} };
}

/** The questions, none of which names big.js, and the files of what each answer found. */
const filesOf = (rows: unknown): string[] =>
  [...new Set(rowsIn(rows).map((row) => String(row['file'])))].toSorted();
const QUESTIONS: readonly {
  readonly tool: string;
  readonly args: Record<string, unknown>;
  readonly found: (result: Record<string, unknown>) => unknown;
  /** Under no limit, and without the links of big.js. */
  readonly whole: unknown;
  readonly limited: unknown;
}[] = [
  {
    tool: 'callers_of',
    args: { target: G },
    found: (result) => filesOf(result['rows']),
    whole: ['big.js'],
    limited: [],
  },
  {
    tool: 'importers',
    args: { path: 'lib.ts' },
    found: (result) => filesOf(result['rows']),
    whole: ['big.js', 'few.ts'],
    limited: ['few.ts'],
  },
  {
    tool: 'path_between, what a change of g could break',
    args: { from: G },
    found: (result) => [result['complete'], filesOf(result['groups'])],
    whole: [true, ['big.js', 'few.ts', 'lib.ts', 'top.ts']],
    limited: [false, ['few.ts', 'lib.ts']],
  },
  {
    tool: 'path_between, from top to g',
    args: { from: TOP, to: G },
    found: (result) => result['found'],
    whole: true,
    limited: false,
  },
  {
    tool: 'path_between, back from g to top',
    args: { from: G, to: TOP, direction: 'backward' },
    found: (result) => result['found'],
    whole: true,
    limited: false,
  },
];

describe.skipIf(!available)(
  'the MCP tools on a graph with a file its links put over the row limit (issue 113)',
  { timeout: 60_000 },
  () => {
    it.each(['an index', 'a watch'] as const)(
      'after %s: no answer that misses its links looks whole, and its own calls say why they have none',
      async (by) => {
        const w = await world();
        await w.index(UNLIMITED);
        const whole = await w.client();
        for (const { tool, args, found, whole: want } of QUESTIONS) {
          // oxlint-disable-next-line no-await-in-loop -- one question after the other
          const { envelope, result } = await ask(whole, tool.split(',')[0] ?? '', args);
          expect([tool, found(result)]).toEqual([tool, want]);
          expect(envelope).toMatchObject({ status: 'ready', partial: false, stale_nodes: [] });
          expect(envelope).not.toHaveProperty('not_ready');
        }

        const limit = (w.rows.get('big.js') ?? 0) - 1;
        if (by === 'an index') await w.index(limit);
        else await w.watchBringsG(limit);
        const limited = await w.client();
        for (const { tool, args, found, limited: want } of QUESTIONS) {
          // oxlint-disable-next-line no-await-in-loop
          const { envelope, result } = await ask(limited, tool.split(',')[0] ?? '', args);
          expect([tool, found(result)]).toEqual([tool, want]);
          expect(envelope).toMatchObject({
            status: 'ready',
            partial: true,
            not_ready: { code_files: 1, see: expect.stringContaining('stale_files') },
          });
        }

        // big.js as the asking side: its calls are there, each with why it has no target.
        const callees = await ask(limited, 'callees_of', { target: BIG, limit: 100 });
        expect(callees.envelope).toMatchObject({ partial: true, not_ready: { code_files: 1 } });
        const calls = rowsIn(callees.result['rows']);
        expect(calls).toHaveLength(CALLS + 1);
        for (const call of calls) {
          expect(call).toMatchObject({ resolution: 'unresolved', reason: 'too-many-rows' });
        }

        // What `see` points at names the file, its rows, the limit and the key.
        const { result: status } = await ask(limited, 'graph_status', {});
        expect(status['stale_files']).toMatchObject({
          total: 1,
          files: [
            {
              path: 'big.js',
              stale_reason: expect.stringMatching(
                new RegExp(`${String(limit + 1)} rows.* ${String(limit)} .*${KEY}`),
              ),
            },
          ],
        });
      },
    );
  },
);
