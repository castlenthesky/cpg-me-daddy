// Post-implementation tests of the index run's stages (index-run/): each closes one survivor of
// sprint 13D's sabotage, named on its test. The expected values are runIndexWith's doc comment's (in
// engine.ts), IndexRun's and buildTsProject's, and every test passes on the runIndexWith these stages
// were cut from.

import { createHash } from 'node:crypto';
import { unlinkSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createExtractor } from '@cpg/extract';
import type { GraphPayload } from '@cpg/model';
import type { ProcessHost } from '@cpg/resolve';
import { createMemoryStore, type MemoryStore } from '@cpg/sink';
import type { CpgStoreConfig, OpenedCpgStore, WriteOp } from '@cpg/store';
import type { RawWatchEvent, WatchBackend } from '@cpg/watch';
import { afterEach, describe, expect, it } from 'vitest';
import { createEngine, type EngineDeps } from './engine';
import type { IndexProgress, IndexReport, StoreTarget, WatchEvent } from './port';

const TARGET: StoreTarget = { host: 'localhost', port: 6382, graph: 'cpg' };
const AS_ROOT = process.getuid?.() === 0;
const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');
type Files = Readonly<Record<string, string>>;

const roots: string[] = [];
const locked: string[] = [];
const controllers: AbortController[] = [];
const running: Promise<void>[] = [];
afterEach(async () => {
  for (const c of controllers.splice(0)) c.abort();
  await Promise.all(running.splice(0));
  await Promise.all(locked.splice(0).map((abs) => chmod(abs, 0o755)));
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

async function put(root: string, files: Files): Promise<void> {
  for (const [path, text] of Object.entries(files)) {
    // oxlint-disable-next-line no-await-in-loop -- two files may share a directory still to be made
    await mkdir(dirname(join(root, path)), { recursive: true });
    // oxlint-disable-next-line no-await-in-loop -- as above
    await writeFile(join(root, path), text);
  }
}
async function tree(files: Files): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'cpg-index-run-'));
  roots.push(root);
  await put(root, files);
  return root;
}
async function lock(root: string, path = '.'): Promise<void> {
  locked.push(join(root, path));
  await chmod(join(root, path), 0o000);
}

/** `store` with every op it is sent recorded. */
function recorded(store: MemoryStore): { readonly sink: MemoryStore; readonly ops: WriteOp[] } {
  const ops: WriteOp[] = [];
  const write: MemoryStore['write'] = (op) => {
    ops.push(op);
    return store.write(op);
  };
  return { sink: { ...store, write }, ops };
}

const read = (): Promise<never> => Promise.reject(new Error('read not expected'));
const schemaVersion = async (): Promise<undefined> => undefined;

interface Options {
  readonly deps?: EngineDeps;
  /** The graph FalkorDB holds, as it outlives every process; absent: a memory session. */
  readonly durable?: MemoryStore;
  readonly onProgress?: (progress: IndexProgress, stop: () => void) => void;
}
/** One index by a fresh engine (a fresh process), and every op its memory store was sent. */
async function index(root: string, { deps, durable, onProgress }: Options = {}) {
  const { sink, ops } = recorded(deps?.memoryStore ?? createMemoryStore({ id: 'memory' }));
  const openFalkor = async (config: CpgStoreConfig): Promise<OpenedCpgStore> => {
    if (durable === undefined) throw new Error('no FalkorDB in this session');
    return {
      store: { ...durable, graphName: config.graph, read, schemaVersion },
      bootstrapReport: undefined,
      endpoint: { host: config.host, port: config.port },
      close: async () => {},
    };
  };
  const engine = createEngine(
    {
      version: '0',
      consumers: { inspect: false, store: durable ? 'falkor' : 'memory', vscode: false },
    },
    {
      extractBuild: async () => 'b',
      ...deps,
      memoryStore: sink,
      ...(durable ? { openFalkor, falkorSink: () => ({ ...durable, close: async () => {} }) } : {}),
    },
  );
  const session = await engine.connect(TARGET, { readOnly: false });
  const controller = new AbortController();
  const run: Promise<IndexReport> = engine.index(
    { config: { root }, session, resumeFrom: null },
    (progress) => onProgress?.(progress, () => controller.abort()),
    controller.signal,
  );
  return { report: await run, ops };
}
async function openStore(): Promise<MemoryStore> {
  const store = createMemoryStore({ id: 'kept' });
  await store.open();
  return store;
}

/** The run's merge-filesystem op, and its other ops as `kind file`, in write order. */
function writesOf(ops: readonly WriteOp[]) {
  const [first, ...rest] = ops;
  if (first?.kind !== 'merge-filesystem') throw new Error('the first op is not merge-filesystem');
  return {
    merge: first,
    code: rest.map((op) => ('file' in op ? `${op.kind} ${op.file}` : op.kind)),
  };
}

describe('the walk stage', () => {
  // Survivor walk #6: the root in U "rejects, right after the walk and before any write".
  it.skipIf(AS_ROOT)('an unreadable root rejects before any progress is reported', async () => {
    const root = await tree({ 'a.py': 'a = 1\n' });
    await lock(root);
    const seen: IndexProgress[] = [];
    await expect(index(root, { onProgress: (p) => seen.push(p) })).rejects.toThrow(
      `workspace root cannot be read: ${root}`,
    );
    expect(seen).toEqual([]);
  });

  // Survivor walk #7: "an unreadable FILE `isTsProjectFile` accepts enters `configTexts`"; a
  // directory of that name is not one.
  it.skipIf(AS_ROOT)(
    'an unreadable directory named tsconfig.json is no configuration',
    async () => {
      const root = await tree({ 'a.py': 'a = 1\n', 'tsconfig.json/x.py': 'x = 1\n' });
      await lock(root, 'tsconfig.json');
      const { report } = await index(root);
      expect(report.unreadable.map((u) => `${u.entry} ${u.path}`)).toEqual([
        'directory tsconfig.json',
      ]);
      expect(report.warnings.filter((w) => w.startsWith('ts config:'))).toEqual([]);
    },
  );

  // Survivor context #1: durationMs is the run's own time, not the process's.
  it('the report times the run alone', async () => {
    const root = await tree({ 'a.py': 'a = 1\n' });
    const start = performance.now();
    const { report } = await index(root);
    expect(report.durationMs).toBeLessThanOrEqual(performance.now() - start);
  });
});

const extending = (target: string): string => JSON.stringify({ extends: target });

describe('the configuration stage', () => {
  // Survivor configuration #1: "the index reads every extends target": each keeps its own text.
  it('two extends targets of one round each keep their own text', async () => {
    const root = await tree({
      'one/tsconfig.json': extending('../base/one.json'),
      'two/tsconfig.json': extending('../base/two.json'),
      'base/one.json': '{}',
      'base/two.json': '{ "compilerOptions": ',
    });
    const { report } = await index(root);
    expect(report.warnings.filter((w) => w.includes('base/'))).toEqual([
      'ts config: base/two.json: not valid JSON',
    ]);
  });

  // Survivor configuration #3: a target the probe cannot read is held as `undefined`, which
  // buildTsProject names `<P>: could not be read as UTF-8 text`, not as an empty file.
  it('an extends target gone since the walk is unknown, not empty', async () => {
    const root = await tree({
      'tsconfig.json': extending('./base/one.json'),
      'base/one.json': '{}',
    });
    const { report } = await index(root, {
      onProgress: ({ phase }) => {
        if (phase === 'walked') unlinkSync(join(root, 'base/one.json'));
      },
    });
    expect(report.warnings.filter((w) => w.includes('base/'))).toEqual([
      'ts config: base/one.json: could not be read as UTF-8 text',
    ]);
  });
});

/** A CPython that rejects every file, at 1:0 with `'return' outside function`. */
const rejectingHost: ProcessHost = {
  spawn() {
    const outs: ((chunk: Uint8Array) => void)[] = [];
    const exits: ((code: number | null) => void)[] = [];
    const emit = (line: object): void => {
      for (const out of outs) out(new TextEncoder().encode(`${JSON.stringify(line)}\n`));
    };
    const no = {
      ok: false,
      type: 'SyntaxError',
      msg: "'return' outside function",
      line: 1,
      col: 0,
    };
    setImmediate(() => emit({ ready: '3.12', impl: 'cpython' }));
    return {
      write(chunk) {
        for (const line of new TextDecoder().decode(chunk).split('\n').filter(Boolean)) {
          const id: unknown = Reflect.get(Object(JSON.parse(line)), 'id');
          setImmediate(() => emit({ id, ...no }));
        }
      },
      onStdout: (listener) => void outs.push(listener),
      onExit: (listener) => void exits.push(listener),
      kill: () => void setImmediate(() => exits.forEach((exit) => exit(null))),
    };
  },
};
const judging: EngineDeps = {
  processHost: rejectingHost,
  locatePython: async () => ({ kind: 'found', command: 'cpython-3.12' }),
};
const PYPROJECT = '[project]\nname = "p"\nrequires-python = "==3.12.*"\n';
const REJECTED = "1:0 rejected 3.12 SyntaxError: 'return' outside function";

const syntaxErrorOf = (g: GraphPayload, path: string): unknown =>
  g.nodes.find((n) => n.id === `file:${path}`)?.data?.['syntax_error'];
const noChain = (): never => {
  throw new Error('no chain');
};

describe('the judging stage: a judged file replaces its extraction everywhere after that', () => {
  // Survivor judge #5: the writes take a file from its code tier result when the pass failed.
  it('a failed resolve pass still writes what CPython said', async () => {
    const root = await tree({ 'pyproject.toml': PYPROJECT, 'r.py': 'return 1\n' });
    const memoryStore = await openStore();
    const { report } = await index(root, {
      deps: { ...judging, memoryStore, createResolvers: noChain },
    });
    expect(report.warnings).toContain('resolve pass failed: no chain');
    expect(syntaxErrorOf(await memoryStore.readAll(), 'r.py')).toBe(REJECTED);
  });

  // Loop 13 decision 560: a failed pass's files are marked in every store the session writes.
  it('a failed resolve pass marks its files stale in FalkorDB too, after the last write', async () => {
    const durable = await openStore();
    const root = await tree({ 'a.py': 'f()\n', 'gone.py': 'x = 1\n' });
    await index(root, { durable });
    await rm(join(root, 'gone.py'));
    const { ops } = await index(root, { durable, deps: { createResolvers: noChain } });
    expect(writesOf(ops).code).toEqual(['replace-file a.py', 'delete-file gone.py', 'mark-stale']);
    const file = (await durable.readAll()).nodes.find((n) => n.id === 'file:a.py');
    expect(file?.data).toMatchObject({
      status: 'stale',
      stale_reason: 'resolve pass failed: no chain',
    });
  });

  // Survivor judge #8: a file CPython does not judge goes on beside the judged ones.
  it('a TypeScript file beside a judged Python file is still resolved', async () => {
    const root = await tree({
      'pyproject.toml': PYPROJECT,
      'r.py': 'return 1\n',
      'lib.ts': 'export function helper() {\n  return 1;\n}\n',
      'use.ts': "import { helper } from './lib';\nexport function run() {\n  return helper();\n}\n",
    });
    const memoryStore = await openStore();
    await index(root, { deps: { ...judging, memoryStore } });
    const graph = await memoryStore.readAll();
    expect(syntaxErrorOf(graph, 'r.py')).toBe(REJECTED);
    const calls = graph.edges.filter((e) => e.type === 'CALLS');
    expect(calls.map((e) => e.data?.['status'])).toEqual(['resolved']);
  });
});

describe('the write stage', () => {
  // Survivor write #11: the walked files' replace-files, then the manifests', whatever the walk order.
  it('every code file is written before the first manifest', async () => {
    const root = await tree({
      'a.py': 'a = 1\n',
      'package.json': '{ "name": "p" }',
      'z.py': 'z = 1\n',
    });
    const { ops } = await index(root);
    expect(writesOf(ops).code).toEqual([
      'replace-file a.py',
      'replace-file z.py',
      'replace-file package.json',
    ]);
  });

  // Survivor stored #4 (owner decisions 290, 291): "every stored file path the walk did not find as
  // a FILE" is a removal; only FalkorDB holds this one.
  it('a file FalkorDB holds whose path is now a directory is removed', async () => {
    const durable = await openStore();
    const root = await tree({ 'lib.py': 'x = 1\n' });
    await index(root, { durable });
    await rm(join(root, 'lib.py'));
    await put(root, { 'lib.py/inner.py': 'y = 1\n' });
    const { ops } = await index(root, { durable });
    expect(writesOf(ops).merge.removals).toEqual(['lib.py']);
    expect(writesOf(ops).code).toEqual(['replace-file lib.py/inner.py', 'delete-file lib.py']);
  });

  // Survivor stored #1: what FalkorDB holds is read whatever the memory store holds.
  it('a path only FalkorDB holds is removed when the memory store is not empty', async () => {
    const durable = await openStore();
    const root = await tree({ 'a.py': 'a = 1\n', 'gone.py': 'g = 1\n' });
    await index(root, { durable });
    await rm(join(root, 'gone.py'));
    const memoryStore = await openStore();
    await index(root, { deps: { memoryStore } });
    const { ops } = await index(root, { durable, deps: { memoryStore } });
    expect(writesOf(ops).merge.removals).toEqual(['gone.py']);
    expect(writesOf(ops).code).toContain('delete-file gone.py');
  });
});

describe('the stored paths an unreadable path covers (BMO-188)', () => {
  // Survivor stored #13: "a kept FILE whose language the code tier covers then becomes an error
  // FILE"; another stays as stored.
  it.skipIf(AS_ROOT)('a kept file of a language with no extractor is no error', async () => {
    const extractor = { ...createExtractor(), grammars: ['python'] };
    const memoryStore = await openStore();
    const root = await tree({ 'locked/p.py': 'p = 1\n', 'locked/t.ts': 'export const t = 1;\n' });
    await index(root, { deps: { memoryStore, extractor } });
    await lock(root, 'locked');
    const { ops } = await index(root, { deps: { memoryStore, extractor } });
    expect(writesOf(ops).merge.files.map((row) => row.key)).toEqual(['locked/p.py', 'locked/t.ts']);
    expect(writesOf(ops).code).toEqual(['replace-file locked/p.py']);
  });

  // Survivor stored #9: a stored FILE is KEPT when its "stored revision is not empty".
  it.skipIf(AS_ROOT)(
    'a stored file with an empty revision is neither rewritten nor removed',
    async () => {
      const memoryStore = await openStore();
      const root = await tree({ 'locked/p.py': 'p = 1\n', 'locked/q.py': 'q = 1\n' });
      await index(root, { deps: { memoryStore } });
      await memoryStore.write({
        kind: 'merge-filesystem',
        directories: [],
        files: [
          {
            label: 'FILE',
            key: 'locked/q.py',
            properties: { path: 'locked/q.py', revision_id: '' },
          },
        ],
        links: [],
        moves: [],
        removals: [],
      });
      await lock(root, 'locked');
      const { ops } = await index(root, { deps: { memoryStore } });
      const { merge, code } = writesOf(ops);
      expect(merge.files.map((row) => [row.key, row.properties['revision_id']])).toEqual([
        ['locked/p.py', sha256('p = 1\n')],
      ]);
      expect(merge.removals).toEqual([]);
      expect(code).toEqual(['replace-file locked/p.py']);
    },
  );
});

describe('the report stage', () => {
  // Survivor report #6: an interrupted run that indexed nothing says so too.
  it('an interrupted run of a workspace with no code warns that nothing was indexed', async () => {
    const root = await tree({ 'notes.txt': 'n\n' });
    const { report, ops } = await index(root, { onProgress: (_progress, stop) => stop() });
    expect(report.interrupted).toBe(true);
    expect(report.warnings).toEqual([`no files indexed under ${root}`]);
    expect(ops).toEqual([]);
  });
});

async function until(done: () => boolean): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (!done()) {
    if (Date.now() > deadline) throw new Error('timed out');
    // oxlint-disable-next-line no-await-in-loop -- polling the real event loop
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/**
 * A watch of `root` past its `ready`, over `memoryStore`; `fire` reports a change to `path`.
 * `onSubscribe` runs once its index has ended, before it looks at the disk again.
 */
async function watching(
  root: string,
  memoryStore: MemoryStore,
  onSubscribe: () => Promise<void> = async () => {},
) {
  const capabilities = {
    id: 'fake',
    directoryEvents: 'all',
    moveEvents: 'none',
    reportsErrors: true,
    reportsOverflow: true,
    honoursIgnore: 'none',
    pathCase: 'sensitive',
  } as const;
  let send: ((events: readonly RawWatchEvent[]) => void) | undefined;
  const watchBackend: WatchBackend = {
    capabilities,
    async subscribe(_root, onEvents) {
      send = onEvents;
      await onSubscribe();
      return { capabilities, close: async () => void (send = undefined) };
    },
  };
  const engine = createEngine(
    { version: '0', consumers: { inspect: false, store: 'memory', vscode: false } },
    { memoryStore, watchBackend, extractBuild: async () => 'b' },
  );
  const session = await engine.connect(TARGET, { readOnly: false });
  const events: WatchEvent[] = [];
  const controller = new AbortController();
  controllers.push(controller);
  const config = { root, trailingMs: 5, ceilingMs: 50, cascadeBudgetMs: 60_000 };
  running.push(engine.watch({ config, session }, (e) => events.push(e), controller.signal));
  const batches = () =>
    events.flatMap((e) => (e.kind === 'batch' && e.cause === 'live' ? [e] : []));
  await until(() => events.some((e) => e.kind === 'ready'));
  const fire = (path: string): void =>
    send?.([{ kind: 'changed', path: join(root, path), entry: 'unknown', observedAt: Date.now() }]);
  return { fire, batches };
}

describe('what an index leaves a watch', () => {
  // Survivor stored #8: IndexRun.heldCode is "every node whose label is file-owned", per file: an
  // unchanged file's index applies no write, so they come from the store read.
  it('the first save of a file a second process did not rewrite removes every node it held', async () => {
    const memoryStore = await openStore();
    const root = await tree({ 'a.py': 'def f():\n    return 1\n\n\ndef g():\n    return 2\n' });
    await index(root, { deps: { memoryStore } });
    const { nodes } = await memoryStore.readAll();
    const held = nodes.filter((n) => n.data?.['file'] === 'a.py').map((n) => n.id);
    const w = await watching(root, memoryStore);
    await put(root, { 'a.py': 'x = 1\n' });
    w.fire('a.py');
    await until(() => w.batches().length > 0);
    const removed = w.batches().flatMap((e) => e.deltas.flatMap((d) => d.removedNodeIds));
    expect(held.length).toBeGreaterThan(2);
    expect(held.filter((id) => !removed.includes(id))).toEqual([]);
  });

  // Survivor configuration #15: IndexRun.ambientRevisions is "to seed the watch session", which finds
  // a path gone since the index only when it was told of it. `console` is an external root (D5 of
  // engine-augment.test.ts) unless a source .d.ts that carries, as this one does (D3), says otherwise.
  it('an ambient .d.ts deleted between the index and the watch no longer counts', async () => {
    const memoryStore = await openStore();
    const root = await tree({
      'env.d.ts': 'interface Window { app: AppState }\n',
      'use.ts': "export function f() {\n  console.log('x');\n}\n",
    });
    const answer = async (): Promise<unknown> =>
      (await memoryStore.readAll()).nodes.find((n) => n.type === 'CALL')?.data?.[
        'resolution_reason'
      ];
    await index(root, { deps: { memoryStore } });
    expect(await answer()).toBe('receiver-unknown');
    await watching(root, memoryStore, () => rm(join(root, 'env.d.ts')));
    expect(await answer()).toBe('external-root');
  });
});
