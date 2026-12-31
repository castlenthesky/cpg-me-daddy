// Sprint 15D, loop 15 decision 712 and the controller's point C1.7: `connect` with `rebuild`, and a graph no
// index has finished. From the moment a graph is created or rebuilt until an index has written all of it, a
// reader is refused; a kill or an error in between leaves it refused. The stand-in FalkorDB is a memory
// store with a META_DATA of its own; rebuild.integration.test.ts kills a real process over a real server.
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMemoryStore } from '@cpg/sink';
import type { FalkorStore, OpenCpgStoreOptions, WriteOp } from '@cpg/store';
import { afterEach, describe, expect, it } from 'vitest';
import { createEngine, type EngineConfig, type EngineDeps } from './engine';
import { engineFailureOf } from './falkor-session';
import type { StoreTarget } from './port';

const TARGET: StoreTarget = { host: 'db.local', port: 7100, graph: 'g' };
const FALKOR = { inspect: false, store: 'falkor', vscode: false } as const;
const never = new AbortController().signal;

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
async function workspace(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'cpg-rebuild-'));
  roots.push(root);
  await writeFile(join(root, 'a.py'), 'def f():\n    pass\n');
  return root;
}

interface Meta {
  readonly created_at: string;
  readonly unfinished?: boolean;
}
const WHOLE: Meta = { created_at: 't1', unfinished: false };
const HALF: Meta = { created_at: 't1', unfinished: true };

/** A FalkorDB of one graph whose META_DATA is `meta` (undefined: none), over a memory store. */
function database(meta: Meta | undefined) {
  const state = {
    meta,
    opens: [] as OpenCpgStoreOptions[],
    /** Each caller's Cypher. */
    reads: [] as string[],
    writes: [] as WriteOp[],
    /** Runs before a caller's Cypher, a whole-graph read, or a write. */
    before: (_what: string): void => {},
  };
  const backing = createMemoryStore({ id: 'falkor-store' });
  const store: FalkorStore = {
    ...backing,
    graphName: TARGET.graph,
    // oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- FalkorStore.read's own signature
    async read<T>(cypher: string) {
      const mark = cypher.includes('m.unfinished');
      if (!mark) {
        state.before('read');
        state.reads.push(cypher);
      }
      const rows: readonly unknown[] = mark
        ? state.meta === undefined
          ? []
          : [state.meta]
        : [{ n: 1 }];
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the stand-in's rows
      const data = rows as readonly T[];
      return { data, wallMs: 1, serverMs: 1, meta: [], columns: ['n'] };
    },
    async readAll() {
      state.before('readAll');
      return backing.readAll();
    },
    async fileStates() {
      state.before('fileStates');
      return backing.fileStates();
    },
    async write(op) {
      state.before(`write ${op.kind}`);
      state.writes.push(op);
      if (op.kind !== 'merge-singleton') return backing.write(op);
      if (state.meta !== undefined) state.meta = { ...state.meta, ...op.metadata };
      return {
        applied: true,
        nodesWritten: 0,
        edgesWritten: 0,
        nodesDeleted: 0,
        statementCount: 1,
        durationMs: 0,
      };
    },
    schemaVersion: () => Promise.resolve(undefined),
  };
  const deps: EngineDeps = {
    openFalkor: async ({ host, port }, options) => {
      state.opens.push(options);
      await backing.open();
      return {
        store,
        bootstrapReport: undefined,
        endpoint: { host, port },
        close: () => Promise.resolve(),
      };
    },
  };
  const engine = (config: Partial<EngineConfig> = {}) =>
    createEngine({ version: '0', consumers: FALKOR, ...config }, deps);
  return { state, engine };
}

const failureOf = (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (error: unknown) => engineFailureOf(error),
  );

describe('connect with rebuild', () => {
  it('opens the store with bootstrap told to rebuild, beside the tiers', async () => {
    const { state, engine } = database(HALF);
    await engine().connect(TARGET, { readOnly: false, rebuild: true });
    expect(state.opens).toEqual([
      { readOnly: false, bootstrapOptions: { tiers: ['cfg'], rebuild: true } },
    ]);
  });

  it.each([[{ readOnly: false }], [{ readOnly: false, rebuild: false }]])(
    '%j: bootstrap is not told to',
    async (opts) => {
      const { state, engine } = database(WHOLE);
      await engine().connect(TARGET, opts);
      expect(state.opens[0]?.bootstrapOptions?.rebuild ?? false).toBe(false);
    },
  );

  it.each([
    ['a read-only session', FALKOR, true],
    ['the memory store', { ...FALKOR, store: 'memory' } as const, false],
  ])(
    '%s has nothing to rebuild: engine-rejected, and nothing is opened',
    async (_what, consumers, readOnly) => {
      const { state, engine } = database(WHOLE);
      const connecting = engine({ consumers }).connect(TARGET, { readOnly, rebuild: true });
      expect(await failureOf(connecting)).toMatchObject({ kind: 'engine-rejected' });
      expect(state.opens).toEqual([]);
    },
  );
});

/** Every way to read a session's graph. */
const READERS = ['read', 'verify', 'inspect', 'inspectShared'] as const;
async function reads(how: (typeof READERS)[number], made: ReturnType<typeof createEngine>) {
  const root = await workspace();
  const session = await made.connect(TARGET, { readOnly: true });
  if (how === 'read') return made.read(session, 'MATCH (n) RETURN count(n) AS n', 50);
  if (how === 'verify') return made.verify(session, { root }, null);
  if (how === 'inspect') return made.inspect(session, { root });
  return made.inspectShared?.(session, { root });
}

describe('a graph no index has finished', () => {
  it.each(READERS)(
    '%s refuses it before it reads, and says which graph and what to do',
    async (how) => {
      const { state, engine } = database(HALF);
      const touched: string[] = [];
      state.before = (what) => touched.push(what);
      const failure = await failureOf(reads(how, engine()));
      expect(failure?.kind).toBe('engine-rejected');
      expect(failure?.message).toContain('db.local:7100/g');
      expect(failure?.message).toContain('not whole');
      expect(failure?.message).toContain('cpg index');
      expect(touched).toEqual([]);
    },
  );

  it.each(READERS)('%s refuses one with no META_DATA: a kill right after the drop', async (how) => {
    const failure = await failureOf(reads(how, database(undefined).engine()));
    expect(failure).toMatchObject({ kind: 'engine-rejected' });
    expect(failure?.message).toContain('not whole');
  });

  it.each([
    ['whole', WHOLE],
    ['from before the mark', { created_at: 't1' }],
  ])('a graph that is %s is read by every reader', async (_which, meta) => {
    for (const how of READERS) {
      // oxlint-disable-next-line no-await-in-loop -- one reader after the other
      expect(await failureOf(reads(how, database(meta).engine()))).toBeUndefined();
    }
  });

  it.each([
    ['dropped, and being written again', { created_at: 't2', unfinished: true }],
    ['dropped, and nothing yet', undefined],
    ['rebuilt to its end', { created_at: 't2', unfinished: false }],
  ])('a graph %s while it is read: what was read is refused', async (_what, meta) => {
    for (const how of READERS) {
      const { state, engine } = database(WHOLE);
      state.before = () => {
        state.meta = meta;
      };
      // oxlint-disable-next-line no-await-in-loop -- one reader after the other
      expect(await failureOf(reads(how, engine()))).toMatchObject({ kind: 'engine-rejected' });
    }
  });
});

const index = async (made: ReturnType<typeof createEngine>, signal = never) => {
  const root = await workspace();
  const session = await made.connect(TARGET, { readOnly: false });
  try {
    return await made.index({ config: { root }, session, resumeFrom: null }, () => {}, signal);
  } finally {
    await session.close();
  }
};

describe('the index that finishes a graph', () => {
  it('takes the mark off with its last write, and then the graph is read', async () => {
    const { state, engine } = database(HALF);
    await index(engine());
    expect(state.meta).toEqual(WHOLE);
    expect(state.writes.at(-1)).toEqual({
      kind: 'merge-singleton',
      metadata: { unfinished: false },
    });
    expect(state.writes.filter(({ kind }) => kind === 'merge-singleton')).toHaveLength(1);
    expect(await failureOf(reads('read', engine()))).toBeUndefined();
  });

  it('writes no mark on a graph that is whole: META_DATA stays as it is', async () => {
    const { state, engine } = database(WHOLE);
    await index(engine());
    expect(state.writes.map(({ kind }) => kind)).not.toContain('merge-singleton');
  });

  it('one whose write fails leaves the mark', async () => {
    const { state, engine } = database(HALF);
    state.before = (what) => {
      if (what === 'write replace-file') throw new Error('the server went away');
    };
    await expect(index(engine())).rejects.toThrow('the server went away');
    expect(state.meta).toEqual(HALF);
    state.before = () => {};
    expect(await failureOf(reads('read', engine()))).toMatchObject({ kind: 'engine-rejected' });
  });

  it('one that is stopped before it writes leaves the mark', async () => {
    const { state, engine } = database(HALF);
    const stopped = await index(engine(), AbortSignal.abort());
    expect([stopped.interrupted, state.meta]).toEqual([true, HALF]);
  });

  it('one whose last write, the mark, fails: the index fails', async () => {
    const { state, engine } = database(HALF);
    state.before = (what) => {
      if (what === 'write merge-singleton') throw new Error('the server went away');
    };
    await expect(index(engine())).rejects.toThrow('the server went away');
  });
});
