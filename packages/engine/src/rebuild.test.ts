// Sprint 15D, loop 15 decision 712 and the controller's point C1.7: `connect` with `rebuild`, and a graph no
// index has finished. From the moment a graph is created or rebuilt until an index has written all of it, a
// reader is refused; a kill or an error in between leaves it refused. The stand-in FalkorDB is a memory
// store with a META_DATA of its own; rebuild.integration.test.ts kills a real process over a real server.
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Resolver } from '@cpg/resolve';
import { createMemoryStore } from '@cpg/sink';
import {
  storeError,
  type FalkorStore,
  type OpenCpgStoreOptions,
  type WriteOp,
  type WriteReceipt,
} from '@cpg/store';
import { afterEach, describe, expect, it } from 'vitest';
import { createEngine, type EngineConfig, type EngineDeps } from './engine';
import { EngineError, engineFailureOf, isNotWhole } from './falkor-session';
import type { StoreTarget, WatchEvent } from './port';

const TARGET: StoreTarget = { host: 'db.local', port: 7100, graph: 'g' };
const FALKOR = { inspect: false, store: 'falkor', vscode: false } as const;
const never = new AbortController().signal;
const CAPABILITIES = {
  id: 'silent',
  directoryEvents: 'all',
  moveEvents: 'none',
  reportsErrors: true,
  reportsOverflow: true,
  honoursIgnore: 'none',
  pathCase: 'sensitive',
} as const;

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
async function workspace(source = 'def f():\n    pass\n'): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'cpg-rebuild-'));
  roots.push(root);
  await writeFile(join(root, 'a.py'), source);
  return root;
}

interface Meta {
  readonly created_at: string;
  readonly unfinished?: boolean | null;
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
    /** Runs before a caller's Cypher, a whole-graph read, a write, or the engine's own look (`mark`). */
    before: (_what: string): void => {},
  };
  const backing = createMemoryStore({ id: 'falkor-store' });
  const store: FalkorStore = {
    ...backing,
    graphName: TARGET.graph,
    // oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- FalkorStore.read's own signature
    async read<T>(cypher: string) {
      const mark = cypher.includes('m.unfinished');
      state.before(mark ? 'mark' : 'read');
      if (!mark) state.reads.push(cypher);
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
      // As FalkorDB: with createdAt a MATCH on it, else a MERGE, which makes what is not there.
      const other = op.createdAt !== undefined && op.createdAt !== state.meta?.created_at;
      if (!other) state.meta = { created_at: 'nobody', ...state.meta, ...op.metadata };
      const refused: Partial<WriteReceipt> = { notApplied: { reason: 'other-graph' } };
      return {
        applied: !other,
        ...(other ? refused : {}),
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
  const engine = (config: Partial<EngineConfig> = {}, over: EngineDeps = {}) =>
    createEngine({ version: '0', consumers: FALKOR, ...config }, { ...deps, ...over });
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
type Made = ReturnType<typeof createEngine>;
/** A read of an open session: opening one is never refused, so it is no part of what may fail. */
async function reader(how: (typeof READERS)[number], made: Made): Promise<() => Promise<unknown>> {
  const root = await workspace();
  const session = await made.connect(TARGET, { readOnly: true });
  return async () => {
    if (how === 'read')
      return (await made.read(session, 'MATCH (n) RETURN count(n) AS n', 50)).rows;
    if (how === 'verify')
      return (await made.verify(session, { root }, null)).checks.some(
        ({ id }) => id === 'resolution-health',
      );
    const payload = await (how === 'inspect'
      ? made.inspect(session, { root })
      : made.inspectShared?.(session, { root }));
    return payload?.nodes;
  };
}
const reads = async (how: (typeof READERS)[number], made: Made) => (await reader(how, made))();
/** What each reader answers of the stand-in's graph, which holds no node. */
const ANSWERS = { read: [{ n: 1 }], verify: true, inspect: [], inspectShared: [] };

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
      expect(failure).toHaveProperty('notWhole', true);
      expect(touched.filter((what) => what !== 'mark')).toEqual([]);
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
    // FalkorDB answers a property that is not there with null.
    ['from before the mark, as FalkorDB answers it', { created_at: 't1', unfinished: null }],
  ])('a graph that is %s is read by every reader', async (_which, meta) => {
    for (const how of READERS) {
      // oxlint-disable-next-line no-await-in-loop -- one reader after the other
      expect([how, await reads(how, database(meta).engine())]).toEqual([how, ANSWERS[how]]);
    }
  });

  it.each(READERS)(
    '%s of one session: refused while a graph is not whole, answered once it is, and after the next rebuild',
    async (how) => {
      const { state, engine } = database(HALF);
      const read = await reader(how, engine());
      expect(await failureOf(read())).toMatchObject({ notWhole: true });
      state.meta = WHOLE;
      expect(await read()).toEqual(ANSWERS[how]);
      state.meta = { created_at: 't2', unfinished: true };
      expect(await failureOf(read())).toMatchObject({ notWhole: true });
      state.meta = { created_at: 't2', unfinished: false };
      expect(await read()).toEqual(ANSWERS[how]);
    },
  );

  it.each([
    ['TIMEOUT', 'engine-timeout'],
    ['CONNECTION_LOST', 'engine-unavailable'],
  ] as const)(
    "a look at the graph's mark that fails with %s: the read fails as %s, never as whole or as not whole",
    async (code, kind) => {
      for (const how of READERS) {
        const { state, engine } = database(WHOLE);
        state.before = (what) => {
          if (what === 'mark') throw storeError(code, 'planted');
        };
        const reading = reads(how, engine());
        // oxlint-disable-next-line no-await-in-loop -- one reader after the other
        const [failure, waits] = await reading.then(
          () => [undefined, undefined],
          (error: unknown) => [engineFailureOf(error)?.kind, isNotWhole(error)],
        );
        expect([how, failure, waits]).toEqual([how, kind, false]);
      }
    },
  );

  it.each([
    ['dropped, and being written again', { created_at: 't2', unfinished: true }],
    ['dropped, and nothing yet', undefined],
    ['rebuilt to its end', { created_at: 't2', unfinished: false }],
  ])('a graph %s while it is read: what was read is refused', async (_what, meta) => {
    for (const how of READERS) {
      const { state, engine } = database(WHOLE);
      state.before = (what) => {
        if (what !== 'mark') state.meta = meta;
      };
      // oxlint-disable-next-line no-await-in-loop -- one reader after the other
      expect(await failureOf(reads(how, engine()))).toMatchObject({ notWhole: true });
    }
  });
});

it("isNotWhole: that refusal alone, not a server's no to a query", () => {
  const message = 'errMsg: Unknown function';
  expect(isNotWhole(new EngineError({ kind: 'engine-rejected', message }))).toBe(false);
  expect(isNotWhole(new Error(message))).toBe(false);
  expect(isNotWhole(new EngineError({ kind: 'engine-rejected', message, notWhole: true }))).toBe(
    true,
  );
});

const noLinks = (): readonly Resolver[] => {
  throw new Error('no chain');
};
const index = async (made: Made, signal = never, source?: string) => {
  const root = await workspace(source);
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
      createdAt: 't1',
    });
    expect(state.writes.filter(({ kind }) => kind === 'merge-singleton')).toHaveLength(1);
    expect(await reads('read', engine())).toEqual(ANSWERS.read);
  });

  it('one that writes to no session (a dry run) leaves it on, though the engine holds a write session', async () => {
    const { state, engine } = database(HALF);
    const made = engine();
    await made.connect(TARGET, { readOnly: false });
    const root = await workspace();
    await made.index({ config: { root }, session: null, resumeFrom: null }, () => {}, never);
    expect(state.meta).toEqual(HALF);
    expect(state.writes).toEqual([]);
  });

  it('after the mark-stale of a resolve pass that failed too', async () => {
    const { state, engine } = database(HALF);
    await index(engine({}, { createResolvers: noLinks }), never, 'import os\nos.getcwd()\n');
    expect(state.writes.slice(-2).map(({ kind }) => kind)).toEqual([
      'mark-stale',
      'merge-singleton',
    ]);
  });

  it('a watch takes it off with its index, and its session reads the graph', async () => {
    const { state, engine } = database(HALF);
    const made = engine(
      {},
      {
        watchBackend: {
          capabilities: CAPABILITIES,
          subscribe: async () => ({ capabilities: CAPABILITIES, close: async () => {} }),
        },
      },
    );
    const root = await workspace();
    const session = await made.connect(TARGET, { readOnly: false });
    const events: WatchEvent[] = [];
    const stop = new AbortController();
    const watching = made.watch(
      { session, config: { root } },
      (event) => events.push(event),
      stop.signal,
    );
    await expect.poll(() => events[0]?.kind, { timeout: 20_000 }).toBe('ready');
    expect(state.meta).toEqual(WHOLE);
    expect((await made.inspect(session, { root })).nodes.length).toBeGreaterThan(0);
    stop.abort();
    await watching;
  });

  // Another process's `cpg index --rebuild` at each point of this index.
  const NEXT = { created_at: 't2', unfinished: true };
  it.each<[string, Meta, string, Meta | undefined]>([
    ['whole, rebuilt while it writes', WHOLE, 'write replace-file', NEXT],
    ['not whole, rebuilt while it writes', HALF, 'write replace-file', NEXT],
    ['whole, dropped while it writes', WHOLE, 'write replace-file', undefined],
    ['not whole, dropped while it writes', HALF, 'write replace-file', undefined],
    ['not whole, rebuilt just before the mark goes', HALF, 'write merge-singleton', NEXT],
    ['not whole, dropped just before the mark goes', HALF, 'write merge-singleton', undefined],
  ])(
    'over a graph that was %s: the index fails, and that graph keeps its mark',
    async (_when, at, moment, next) => {
      const { state, engine } = database(at);
      state.before = (what) => {
        if (what === moment) state.meta = next;
      };
      const failure = await failureOf(index(engine()));
      expect(failure).toMatchObject({ kind: 'engine-rejected', notWhole: true });
      expect(failure?.message).toContain('cpg index');
      expect(state.meta).toEqual(next);
      state.before = () => {};
      expect(await failureOf(reads('read', engine()))).toMatchObject({ notWhole: true });
    },
  );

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
      if (what === 'write merge-singleton') throw storeError('CONNECTION_LOST', 'planted');
    };
    expect(await failureOf(index(engine()))).toMatchObject({ kind: 'engine-unavailable' });
    expect(state.meta).toEqual(HALF);
  });
});
