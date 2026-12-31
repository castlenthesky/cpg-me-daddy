// Sprint 15D, the controller's point C1.7, on a real FalkorDB: `cpg index --rebuild` killed between the drop
// and the end of the index leaves a graph no reader takes for a whole one, and the next index finishes it.
// A child process on the built packages does the index and is killed with SIGKILL once it has written a part;
// the reader is another engine. Expected values: the engine port's doc of connect, and a fresh index's graph.
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { GraphPayload } from '@cpg/model';
import {
  bootstrapSchema,
  createFalkorStore,
  type CpgStoreConfig,
  type FalkorGraphClient,
  type OpenCpgStoreOptions,
  type OpenedCpgStore,
} from '@cpg/store';
import { afterEach, describe, expect, it } from 'vitest';
import { HARNESS_PORT, harnessAvailable, openTestGraph } from '../../store/test/support/falkordb';
import { createEngine } from './engine';
import { engineFailureOf } from './falkor-session';
import type { StoreTarget } from './port';

const available = harnessAvailable();
const TIMEOUT = 120_000;
const FALKOR = { inspect: false, store: 'falkor', vscode: false } as const;
const PACKAGES = join(__dirname, '..', '..');
const never = new AbortController().signal;

const ends: (() => Promise<unknown>)[] = [];
const children: ChildProcess[] = [];
afterEach(async () => {
  for (const child of children.splice(0)) child.kill('SIGKILL');
  for (const end of ends.splice(0).toReversed()) {
    // oxlint-disable-next-line no-await-in-loop -- in the reverse order of what was opened
    await end();
  }
});

/**
 * The child's program: `cpg index --rebuild` of argv[1] into graph argv[3] on port argv[2], as the engine does
 * it. After its second replace-file it says so and writes no more.
 */
const CHILD = `
const [root, port, graph] = process.argv.slice(1);
const { createEngine } = require('@cpg/engine');
const { bootstrapSchema, createFalkorStore } = require('@cpg/store');
const { FalkorClient } = require('@cpg/falkordb-service');
const openFalkor = async (config, options) => {
  const client = await FalkorClient.connect({ host: '127.0.0.1', port: Number(port), graph, queryTimeoutMs: 30_000, writeSocketTimeoutMs: 60_000 });
  await client.query('RETURN 1');
  const bootstrapReport = await bootstrapSchema(client, { ...options.bootstrapOptions, constraintTimeoutMs: 30_000 });
  const store = createFalkorStore({ client });
  await store.open();
  let replaced = 0;
  const write = async (op) => {
    const receipt = await store.write(op);
    if (op.kind === 'replace-file' && ++replaced === 2) {
      process.stdout.write('half');
      await new Promise((resolve) => setTimeout(resolve, 600_000));
    }
    return receipt;
  };
  return { store: { ...store, write }, bootstrapReport, endpoint: { host: '127.0.0.1', port: Number(port) }, close: () => store.close() };
};
(async () => {
  const engine = createEngine({ version: '0', consumers: { inspect: false, store: 'falkor', vscode: false } }, { openFalkor });
  const session = await engine.connect({ host: '127.0.0.1', port: Number(port), graph }, { readOnly: false, rebuild: true });
  await engine.index({ config: { root }, session, resumeFrom: null }, () => {}, new AbortController().signal);
})();
`;

/** The graph's client, except close: sessions come and go, the test closes the graph once. */
const shared = (client: FalkorGraphClient): FalkorGraphClient => ({
  graphName: client.graphName,
  query: (cypher, params, opts) => client.query(cypher, params, opts),
  roQuery: (cypher, params, opts) => client.roQuery(cypher, params, opts),
  raw: (args) => client.raw(args),
  listGraphs: () => client.listGraphs(),
  dropGraph: () => client.dropGraph(),
  close: () => Promise.resolve(),
});

async function rig() {
  const root = await mkdtemp(join(tmpdir(), 'cpg-rebuild-kill-'));
  ends.push(() => rm(root, { recursive: true, force: true }));
  for (const name of ['a', 'b', 'c', 'd']) {
    // oxlint-disable-next-line no-await-in-loop -- one file after the other
    await writeFile(join(root, `${name}.py`), `def ${name}():\n    return 1\n`);
  }
  const graph = await openTestGraph('rebuild-kill');
  ends.push(() => graph.close());
  const client = shared(graph.client);
  const target: StoreTarget = { host: '127.0.0.1', port: HARNESS_PORT, graph: client.graphName };
  const openFalkor = async (
    config: CpgStoreConfig,
    options: OpenCpgStoreOptions,
  ): Promise<OpenedCpgStore> => {
    const bootstrapReport =
      options.readOnly === true
        ? undefined
        : await bootstrapSchema(client, options.bootstrapOptions);
    const store = createFalkorStore({ client, queryTimeoutMs: config.queryTimeoutMs });
    await store.open();
    const endpoint = { host: target.host, port: target.port };
    return { store, bootstrapReport, endpoint, close: () => store.close() };
  };
  const engine = () => createEngine({ version: '0', consumers: FALKOR }, { openFalkor });
  const index = async (rebuild = false): Promise<void> => {
    const made = engine();
    const session = await made.connect(target, { readOnly: false, rebuild });
    await made.index({ config: { root }, session, resumeFrom: null }, () => {}, never);
    await session.close();
  };
  /** What a new process reads: the FILEs `cpg query` counts, verify's checks that fail, the graph. */
  const read = async () => {
    const made = engine();
    const session = await made.connect(target, { readOnly: true });
    const files = 'MATCH (f:FILE) RETURN count(f) AS n';
    return {
      query: async () => (await made.read(session, files, 5000)).rows,
      verify: async () =>
        (await made.verify(session, { root }, null)).checks
          .filter(({ state }) => state === 'fail')
          .map(({ id }) => id),
      inspect: () => made.inspect(session, { root }),
    };
  };
  return { root, client, target, index, read };
}

const refusal = (promise: Promise<unknown>): Promise<string | undefined> =>
  promise.then(
    () => undefined,
    (error: unknown) => engineFailureOf(error)?.message,
  );
const shape = ({ nodes, edges }: GraphPayload): unknown => [
  nodes.map(({ id }) => id).toSorted(),
  edges.map(({ source, type, target }) => `${source} ${type} ${target}`).toSorted(),
];

describe.skipIf(!available)('a rebuild that is killed', () => {
  it(
    'leaves a graph that query, verify and inspect refuse; the next index makes it whole',
    { timeout: TIMEOUT },
    async () => {
      const r = await rig();
      await r.index();
      const before = await r.read();
      expect(await before.query()).toEqual([{ n: 4 }]);
      const fresh = shape(await before.inspect());

      const args = ['-e', CHILD, r.root, String(HARNESS_PORT), r.target.graph];
      const child = spawn(process.execPath, args, { cwd: join(PACKAGES, 'engine') });
      children.push(child);
      let out = '';
      let err = '';
      child.stdout.setEncoding('utf8').on('data', (chunk: string) => (out += chunk));
      child.stderr.setEncoding('utf8').on('data', (chunk: string) => (err += chunk));
      const gone = new Promise((resolve) => {
        child.on('exit', (_code, signal) => resolve(signal));
      });
      let ended = false;
      void gone.then(() => (ended = true));
      await expect.poll(() => ended || out === 'half', { timeout: TIMEOUT / 2 }).toBe(true);
      expect([ended, out, ended ? err : '']).toEqual([false, 'half', '']);
      const during = await r.read();
      expect(await refusal(during.query())).toContain('not whole');
      child.kill('SIGKILL');
      expect(await gone).toBe('SIGKILL');

      // The part is there: without the mark a reader would count it.
      const part = await r.client.roQuery<{ n: number }>(
        'MATCH (n:CPG) RETURN count(DISTINCT n.file) AS n',
      );
      expect(part.data).toEqual([{ n: 2 }]);
      const after = await r.read();
      for (const ask of [after.query, after.verify, after.inspect])
        // oxlint-disable-next-line no-await-in-loop -- one reader after the other
        expect(await refusal(ask())).toContain('not whole');
      // The session that was open before the rebuild is refused as well.
      expect(await refusal(before.query())).toContain('not whole');

      await r.index();
      const again = await r.read();
      expect(await again.query()).toEqual([{ n: 4 }]);
      expect(await again.verify()).toEqual([]);
      expect(shape(await again.inspect())).toEqual(fresh);
      expect(await before.query()).toEqual([{ n: 4 }]);
    },
  );

  it('between the drop and the new META_DATA: refused too', { timeout: TIMEOUT }, async () => {
    const r = await rig();
    await r.index();
    const open = await r.read();
    await r.client.dropGraph();
    // No key at all: FalkorDB's own error, classified, whatever its words.
    expect(await refusal(open.query())).toBeDefined();
    await r.client.query('RETURN 1');
    expect(await refusal(open.query())).toContain('not whole');
  });

  it(
    'a graph from before the mark is whole: it has no such property',
    { timeout: TIMEOUT },
    async () => {
      const r = await rig();
      await r.index();
      await r.client.query('MATCH (m:META_DATA) REMOVE m.unfinished');
      const read = await r.read();
      expect([await read.query(), await read.verify()]).toEqual([[{ n: 4 }], []]);
    },
  );
});

describe.skipIf(!available)('a rebuild that ends', () => {
  it(
    'drops what no index would remove, and leaves a whole graph',
    { timeout: TIMEOUT },
    async () => {
      const r = await rig();
      await r.index();
      await r.client.query("CREATE (:STRAY {name: 'x'})");
      const strays = async () =>
        (await r.client.roQuery('MATCH (s:STRAY) RETURN count(s) AS n')).data;
      await r.index();
      expect(await strays()).toEqual([{ n: 1 }]);
      await r.index(true);
      expect(await strays()).toEqual([{ n: 0 }]);
      const after = await r.read();
      expect([await after.query(), await after.verify()]).toEqual([[{ n: 4 }], []]);
    },
  );
});
