// attachGraph (U10.1.1, C-MCP attach, I-4, I-10): the store the config names, reached through
// CpgEngine alone. A recording fake engine drives the states and the calls; the last suite runs the
// real engine on a temp workspace (memory store, a live watch).

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ANALYZE_DEFAULTS, createEngine, EngineError } from '@cpg/engine';
import type {
  CpgEngine,
  EngineConfig,
  EngineSession,
  IndexReport,
  QueryResult,
  StoreTarget,
  WatchEvent,
  WatchRequest,
} from '@cpg/engine';
import { isWorkspacePath, makeNodeId } from '@cpg/model';
import type { GraphPayload } from '@cpg/model';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { attachGraph } from './graph-source';
import type { GraphSource } from './graph-source';

const IDENTITY = { name: '@cpg/engine', version: '1.2.3', languages: ['python'] };
const REPORT: IndexReport = {
  root: '/ws',
  walk: {
    filesSeen: 0,
    filesIndexed: 0,
    filesExcluded: 0,
    filesUnsupported: 0,
    filesTooLarge: 0,
    filesFailed: 0,
  },
  files: [],
  nodesWritten: 0,
  edgesWritten: 0,
  durationMs: 0,
  dryRun: false,
  interrupted: false,
  warnings: [],
  target: null,
  consumers: [],
  // BMO-160 1a R3: IndexReport.python is always present; no Python target here.
  python: {
    targets: [],
    newerSyntax: [],
    floorUnknown: [],
    validity: { state: 'off', releases: [] },
  },
  unreadable: [],
};
const READY_EVENT: WatchEvent = {
  kind: 'ready',
  seq: 0,
  at: 0,
  root: '/ws',
  report: REPORT,
  graphSeq: 0,
};
const batchEvent = (seq: number): WatchEvent => ({
  kind: 'batch',
  seq,
  at: 0,
  cause: 'live',
  changes: [],
  write: { nodesWritten: 0, edgesWritten: 0, statementCount: 0 },
  latencyMs: { t0_t1: null, t1_t2: 0, t2_t3: 0, total: 0 },
  deltas: [],
  graphSeq: seq,
});
const RESULT: QueryResult = { columns: ['n'], rows: [{ n: 1 }], rowCount: 1, elapsedMs: 2 };
const closedEvent = (reason: 'signal' | 'error' | 'eof'): WatchEvent => ({
  kind: 'closed',
  seq: 99,
  at: 0,
  reason,
});
/** The FILE node id of a workspace path (C-MODEL makeNodeId's file form). */
function fileId(path: string): string {
  if (!isWorkspacePath(path)) throw new Error(`not a WorkspacePath: ${path}`);
  return makeNodeId({ form: 'file', path });
}
const payloadOf = (id: string): GraphPayload => ({
  seq: -1,
  nodes: [{ id, type: 'FILE' }],
  edges: [],
});

interface FakeWatch {
  readonly req: WatchRequest;
  readonly signal: AbortSignal;
  readonly emit: (event: WatchEvent) => void;
}

/** A CpgEngine that records every call; connect and inspect are replaceable per test. */
class FakeEngine {
  readonly calls: string[] = [];
  readonly configs: EngineConfig[] = [];
  readonly targets: { target: StoreTarget; readOnly: boolean }[] = [];
  readonly watches: FakeWatch[] = [];
  /** Every session connect opened, in order. */
  readonly sessions: EngineSession[] = [];
  /** ms the watch takes to end after its signal aborts. */
  watchEndDelayMs = 0;
  connect: () => Promise<EngineSession> = () => Promise.resolve(this.session());
  inspect: () => Promise<GraphPayload> = () => Promise.resolve(payloadOf('n'));
  /** Every engine.read, with the session it was given. */
  readonly reads: {
    session: EngineSession;
    cypher: string;
    timeoutMs: number;
    params: unknown;
  }[] = [];
  readResult: () => Promise<QueryResult> = () => Promise.resolve(RESULT);

  readonly create = (config: EngineConfig): CpgEngine => {
    this.configs.push(config);
    return this.engine;
  };

  session(): EngineSession {
    return {
      target: { host: 'h', port: 1, graph: 'g' },
      close: async () => {
        await Promise.resolve();
        this.calls.push('close');
      },
    };
  }

  readonly engine: CpgEngine = {
    identity: IDENTITY,
    connect: (target, opts) => {
      this.calls.push(opts.readOnly ? 'connect-read' : 'connect-write');
      this.targets.push({ target, readOnly: opts.readOnly });
      return this.connect().then((s) => {
        this.sessions.push(s);
        return s;
      });
    },
    index: () => Promise.reject(new Error('index: not used')),
    watch: (req, onEvent, signal) => {
      this.calls.push('watch');
      this.watches.push({ req, signal, emit: onEvent });
      return new Promise<void>((resolve) => {
        signal.addEventListener('abort', () => {
          setTimeout(() => {
            onEvent(closedEvent('signal'));
            this.calls.push('watch-end');
            resolve();
          }, this.watchEndDelayMs);
        });
      });
    },
    verify: () => Promise.reject(new Error('verify: not used')),
    inspect: () => {
      this.calls.push('inspect');
      return this.inspect();
    },
    read: (session, cypher, timeoutMs, params) => {
      this.calls.push('read');
      this.reads.push({ session, cypher, timeoutMs, params });
      return this.readResult();
    },
    doctor: () => Promise.reject(new Error('doctor: not used')),
    schema: () => {
      throw new Error('schema: not used');
    },
  };

  watch(): FakeWatch {
    const w = this.watches[0];
    if (w === undefined) throw new Error('no watch started');
    return w;
  }
}

const dirs: string[] = [];
const sources: GraphSource[] = [];
afterEach(async () => {
  await Promise.all(sources.splice(0).map((s) => s.close()));
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

/** A fresh workspace under a `.git` boundary, with `cpg.config.yaml` when `config` is given. */
async function workspace(config?: string): Promise<string> {
  const top = await mkdtemp(join(tmpdir(), 'cpg-mcp-source-'));
  dirs.push(top);
  await mkdir(join(top, '.git'));
  const ws = join(top, 'ws');
  await mkdir(ws);
  if (config !== undefined) await writeFile(join(ws, 'cpg.config.yaml'), config);
  return ws;
}

const FALKOR =
  'version: 1\nconsumers:\n  store: falkor\nstore:\n  falkor:\n    mode: docker\n    host: 127.0.0.2\n    port: 7001\n    graph: g1\n';
const MEMORY_TUNED =
  'version: 1\nconsumers:\n  inspect: true\n  vscode: true\nwatch:\n  debounce_ms: 120\n  ceiling_ms: 700\n  rescan_interval_ms: 0\n  cascade_budget_ms: 250\nstore:\n  falkor:\n    host: 127.0.0.9\n    port: 7009\n    graph: g9\n';

interface Harness {
  readonly fake: FakeEngine;
  readonly source: GraphSource;
  readonly lines: string[];
  setNow(t: number): void;
}

async function attach(config?: string, fake = new FakeEngine()): Promise<Harness> {
  const ws = await workspace(config);
  const lines: string[] = [];
  let t = 1000;
  const source = attachGraph({
    workspace: ws,
    configFile: undefined,
    version: '1.2.3',
    createEngine: fake.create,
    log: (line) => lines.push(line),
    now: () => t,
  });
  sources.push(source);
  return {
    fake,
    source,
    lines,
    setNow: (v) => {
      t = v;
    },
  };
}

async function indexing(h: Harness): Promise<void> {
  await vi.waitFor(() => {
    expect(h.source.status().state).toBe('indexing');
  });
}

describe('attachGraph: starting', () => {
  it('returns at once in starting, before any engine is built', async () => {
    const h = await attach();
    expect(h.source.status()).toStrictEqual({
      state: 'starting',
      root: expect.stringMatching(/ws$/),
      store: null,
      engine: null,
      configFile: null,
      warnings: [],
      generation: 0,
      updatedAt: null,
      error: null,
    });
    expect(h.fake.configs).toEqual([]);
    expect(await h.source.read()).toBeNull();
  });
});

describe('attachGraph: memory', () => {
  it('builds the engine with only the store consumer on, even when the file turns others on', async () => {
    const h = await attach(MEMORY_TUNED);
    await indexing(h);
    expect(h.fake.configs).toStrictEqual([
      {
        version: '1.2.3',
        consumers: { inspect: false, vscode: false, store: 'memory' },
        tiers: { cfg: true },
      },
    ]);
    expect(h.fake.targets).toStrictEqual([
      { target: { host: '127.0.0.9', port: 7009, graph: 'g9' }, readOnly: false },
    ]);
    expect(h.source.status()).toMatchObject({
      store: 'memory',
      engine: IDENTITY,
      configFile: expect.stringMatching(/cpg\.config\.yaml$/),
      generation: 0,
    });
  });

  // L2d (controller decision 256): the file's tier switch builds the engine, as at the CLI.
  it('a file turning the statement tier off builds the engine with tiers cfg false', async () => {
    const h = await attach(`${MEMORY_TUNED}tiers:\n  cfg: false\n`);
    await indexing(h);
    expect(h.fake.configs).toStrictEqual([
      {
        version: '1.2.3',
        consumers: { inspect: false, vscode: false, store: 'memory' },
        tiers: { cfg: false },
      },
    ]);
  });

  it('watches with the config and its watch timings on the write session', async () => {
    const h = await attach(MEMORY_TUNED);
    await indexing(h);
    const { req } = h.fake.watch();
    expect(req.config).toMatchObject({
      root: h.source.status().root,
      trailingMs: 120,
      ceilingMs: 700,
      rescanIntervalMs: 0,
      // Sprint 90h: the per-save cascade budget from the file (decision 264), as apps/vscode passes it.
      cascadeBudgetMs: 250,
    });
    expect(h.fake.calls).toEqual(['connect-write', 'watch']);
    expect(req.session).toBe(h.fake.sessions[0]);
  });

  // Sprint 90h: with no file value the resolved configuration's default (1000) is passed, not left
  // to the engine; 0 (every cascade file marked stale) is passed as 0, not dropped as falsy.
  it('watches with the default cascade budget, and with 0 when the file says 0', async () => {
    const dflt = await attach();
    await indexing(dflt);
    expect(dflt.fake.watch().req.config).toMatchObject({ cascadeBudgetMs: 1000 });
    const zero = await attach('version: 1\nwatch:\n  cascade_budget_ms: 0\n');
    await indexing(zero);
    expect(zero.fake.watch().req.config).toMatchObject({ cascadeBudgetMs: 0 });
  });

  it('is ready on the ready event and counts each batch as a generation', async () => {
    const h = await attach();
    await indexing(h);
    h.setNow(5000);
    h.fake.watch().emit(READY_EVENT);
    h.setNow(6000);
    expect(h.source.status()).toMatchObject({ state: 'ready', generation: 1, updatedAt: 5000 });
    h.setNow(7000);
    h.fake.watch().emit(batchEvent(1));
    h.fake.watch().emit(batchEvent(2));
    h.setNow(8000);
    expect(h.source.status()).toMatchObject({ state: 'ready', generation: 3, updatedAt: 7000 });
    expect(h.lines.filter((l) => l.includes('ready'))).toHaveLength(1);
    expect(h.lines.some((l) => l.includes('indexing'))).toBe(true);
  });

  it("keeps the watch's last word on the files without a checker's answers (decision 773)", async () => {
    const h = await attach();
    await indexing(h);
    const said: (number | undefined)[] = [h.source.status().filesWithoutChecker];
    const events = [
      { ...READY_EVENT, filesWithoutChecker: 0 },
      { ...batchEvent(1), filesWithoutChecker: 3 },
      { ...batchEvent(2), cause: 'cascade', filesWithoutChecker: 2 } as const,
    ];
    for (const event of events) {
      h.fake.watch().emit(event);
      said.push(h.source.status().filesWithoutChecker);
    }
    expect(said).toEqual([undefined, 0, 3, 2]);
  });

  it('reads once per generation and again after a batch', async () => {
    const h = await attach();
    await indexing(h);
    h.fake.watch().emit(READY_EVENT);
    let n = 0;
    h.fake.inspect = () => Promise.resolve(payloadOf(`p${(n += 1)}`));
    const [a, b] = await Promise.all([h.source.read(), h.source.read()]);
    const c = await h.source.read();
    expect(a).toBe(b);
    expect(c).toBe(a);
    expect(a?.nodes[0]?.id).toBe('p1');
    h.fake.watch().emit(batchEvent(1));
    expect((await h.source.read())?.nodes[0]?.id).toBe('p2');
    expect(h.fake.calls.filter((c2) => c2 === 'inspect')).toHaveLength(2);
  });

  it('a memory read takes the shared graph when the engine offers it, once per generation', async () => {
    const h = await attach();
    await indexing(h);
    h.fake.watch().emit(READY_EVENT);
    let n = 0;
    h.fake.engine.inspectShared = () => {
      h.fake.calls.push('inspect-shared');
      return Promise.resolve(payloadOf(`s${(n += 1)}`));
    };
    const [a, b] = await Promise.all([h.source.read(), h.source.read()]);
    expect(b).toBe(a);
    expect(a?.nodes[0]?.id).toBe('s1');
    h.fake.watch().emit(batchEvent(1));
    expect((await h.source.read())?.nodes[0]?.id).toBe('s2');
    expect(h.fake.calls.filter((c) => c === 'inspect-shared')).toHaveLength(2);
    expect(h.fake.calls).not.toContain('inspect');
  });

  it('reads while indexing, through the open session', async () => {
    const h = await attach();
    await indexing(h);
    expect((await h.source.read())?.nodes[0]?.id).toBe('n');
  });

  it('does not keep a failed read, and the state does not change', async () => {
    const h = await attach();
    await indexing(h);
    h.fake.watch().emit(READY_EVENT);
    const before = h.source.status();
    h.fake.inspect = () => Promise.reject(new Error('read broke'));
    await expect(h.source.read()).rejects.toThrow('read broke');
    expect(h.source.status()).toStrictEqual(before);
    h.fake.inspect = () => Promise.resolve(payloadOf('again'));
    expect((await h.source.read())?.nodes[0]?.id).toBe('again');
    expect(h.source.status()).toStrictEqual(before);
  });

  it('logs each config warning and keeps them in the status', async () => {
    const h = await attach('version: 1\nlanguages:\n  python: true\n');
    await indexing(h);
    const warnings = h.source.status().warnings;
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("'languages'");
    expect(h.lines.filter((l) => l.includes(warnings[0] ?? '<none>'))).toHaveLength(1);
  });

  it('logs a warning event and stays ready', async () => {
    const h = await attach();
    await indexing(h);
    h.fake.watch().emit(READY_EVENT);
    h.fake.watch().emit({ kind: 'warning', seq: 1, at: 0, message: 'a.py: too large' });
    expect(h.lines.some((l) => l.includes('a.py: too large'))).toBe(true);
    expect(h.source.status().state).toBe('ready');
  });

  it('turns a watch error into the error state and closes the session', async () => {
    const h = await attach();
    await indexing(h);
    h.fake.watch().emit(READY_EVENT);
    h.fake.watch().emit({
      kind: 'error',
      seq: 1,
      at: 0,
      error: { kind: 'workspace', path: '/ws', message: 'root-missing: /ws' },
    });
    expect(h.source.status()).toMatchObject({ state: 'error', error: 'root-missing: /ws' });
    expect(h.lines.some((l) => l.includes('root-missing: /ws'))).toBe(true);
    await vi.waitFor(() => {
      expect(h.fake.calls).toContain('close');
    });
    expect(await h.source.read()).toBeNull();
  });

  it('is error on a watch error while indexing, and stays error whatever comes after', async () => {
    const h = await attach();
    await indexing(h);
    h.fake.watch().emit({
      kind: 'error',
      seq: 0,
      at: 0,
      error: { kind: 'engine-rejected', message: 'index failed' },
    });
    expect(h.source.status()).toMatchObject({
      state: 'error',
      error: 'index failed',
      generation: 0,
    });
    h.fake.watch().emit(READY_EVENT);
    h.fake.watch().emit(batchEvent(1));
    expect(h.source.status()).toMatchObject({
      state: 'error',
      error: 'index failed',
      generation: 0,
      updatedAt: null,
    });
  });

  it('turns a closed event it did not cause into the error state', async () => {
    const h = await attach();
    await indexing(h);
    h.fake.watch().emit(READY_EVENT);
    h.fake.watch().emit(closedEvent('eof'));
    expect(h.source.status()).toMatchObject({ state: 'error', error: 'the watch closed: eof' });
    await vi.waitFor(() => {
      expect(h.fake.calls).toContain('close');
    });
  });

  it('close() aborts the watch, waits for it to end, then closes the session, once', async () => {
    const fake = new FakeEngine();
    fake.watchEndDelayMs = 20;
    const h = await attach(undefined, fake);
    await indexing(h);
    h.fake.watch().emit(READY_EVENT);
    await Promise.all([h.source.close(), h.source.close()]);
    await h.source.close();
    expect(h.fake.watch().signal.aborted).toBe(true);
    expect(h.fake.calls.slice(-2)).toEqual(['watch-end', 'close']);
    expect(h.fake.calls.filter((c) => c === 'close')).toHaveLength(1);
    expect(h.source.status().state).toBe('ready');
    expect(await h.source.read()).toBeNull();
  });

  it('closes a session that opens after close(), and starts no watch', async () => {
    const fake = new FakeEngine();
    let open: ((s: EngineSession) => void) | undefined;
    fake.connect = () =>
      new Promise<EngineSession>((resolve) => {
        open = resolve;
      });
    const h = await attach(undefined, fake);
    await vi.waitFor(() => {
      expect(fake.calls).toEqual(['connect-write']);
    });
    const closing = h.source.close();
    open?.(fake.session());
    await closing;
    await vi.waitFor(() => {
      expect(fake.calls).toEqual(['connect-write', 'close']);
    });
    expect(await h.source.read()).toBeNull();
  });
});

describe('attachGraph: falkor', () => {
  it('builds the engine with the store settings and connects read-only, without a watch', async () => {
    const h = await attach(FALKOR);
    await vi.waitFor(() => {
      expect(h.source.status().state).toBe('ready');
    });
    expect(h.fake.configs).toStrictEqual([
      {
        version: '1.2.3',
        consumers: { inspect: false, vscode: false, store: 'falkor' },
        store: { mode: 'docker', queryTimeoutMs: 30000 },
        tiers: { cfg: true },
      },
    ]);
    expect(h.fake.targets).toStrictEqual([
      { target: { host: '127.0.0.2', port: 7001, graph: 'g1' }, readOnly: true },
    ]);
    expect(h.fake.calls).toEqual(['connect-read']);
    expect(h.source.status()).toMatchObject({ store: 'falkor', generation: 1, updatedAt: 1000 });
    expect(h.source.status().filesWithoutChecker).toBeUndefined();
  });

  it('reads afresh on every call', async () => {
    const h = await attach(FALKOR);
    await vi.waitFor(() => {
      expect(h.source.status().state).toBe('ready');
    });
    let n = 0;
    h.fake.inspect = () => Promise.resolve(payloadOf(`p${(n += 1)}`));
    expect((await h.source.read())?.nodes[0]?.id).toBe('p1');
    expect((await h.source.read())?.nodes[0]?.id).toBe('p2');
  });

  it('closes the read-only session on close()', async () => {
    const h = await attach(FALKOR);
    await vi.waitFor(() => {
      expect(h.source.status().state).toBe('ready');
    });
    await h.source.close();
    expect(h.fake.calls).toEqual(['connect-read', 'close']);
  });
});

// Sprint 90j: GraphSource.query, engine.read on the held session, for query_cypher.
/** A ready source: falkor with `config`, else memory after the watch's ready event. */
async function ready(config?: string): Promise<Harness> {
  const h = await attach(config);
  if (config === undefined) {
    await indexing(h);
    h.fake.watch().emit(READY_EVENT);
  }
  await vi.waitFor(() => {
    expect(h.source.status().state).toBe('ready');
  });
  return h;
}

describe('attachGraph: query', () => {
  it("hands the cypher, the timeout and the params to engine.read on the session it holds, and gives the engine's result", async () => {
    const h = await ready(FALKOR);
    const params = { name: 'f', ids: [1, 2] };
    const result = await h.source.query('MATCH (n) RETURN n', 750, params);
    expect(result).toBe(RESULT);
    expect(h.fake.reads).toHaveLength(1);
    expect(h.fake.reads[0]?.session).toBe(h.fake.sessions[0]);
    expect(h.fake.reads[0]).toMatchObject({ cypher: 'MATCH (n) RETURN n', timeoutMs: 750 });
    expect(h.fake.reads[0]?.params).toBe(params);
  });

  it('hands undefined params on as undefined', async () => {
    const h = await ready(FALKOR);
    await h.source.query('RETURN 1', 10, undefined);
    expect(h.fake.reads).toStrictEqual([
      { session: h.fake.sessions[0], cypher: 'RETURN 1', timeoutMs: 10, params: undefined },
    ]);
  });

  it('does not look at the store: on a memory source it reads through the write session too', async () => {
    const h = await ready();
    await h.source.query('RETURN 1', 10, undefined);
    expect(h.fake.reads[0]?.session).toBe(h.fake.sessions[0]);
    expect(h.fake.calls).toEqual(['connect-write', 'watch', 'read']);
  });

  it('passes a rejection on unchanged, keeps the state, and the next call reads again', async () => {
    const h = await ready(FALKOR);
    const failure = new EngineError({
      kind: 'engine-timeout',
      budgetMs: 5,
      elapsedMs: 6,
      message: 'slow',
    });
    h.fake.readResult = () => Promise.reject(failure);
    await expect(h.source.query('RETURN 1', 5, undefined)).rejects.toBe(failure);
    expect(h.source.status()).toMatchObject({ state: 'ready', error: null, generation: 1 });
    h.fake.readResult = () => Promise.resolve(RESULT);
    expect(await h.source.query('RETURN 1', 5, undefined)).toBe(RESULT);
    expect(h.fake.reads).toHaveLength(2);
  });

  it('is null before any session opens, and reads nothing', async () => {
    const fake = new FakeEngine();
    let open: ((s: EngineSession) => void) | undefined;
    fake.connect = () =>
      new Promise<EngineSession>((resolve) => {
        open = resolve;
      });
    const h = await attach(FALKOR, fake);
    await vi.waitFor(() => {
      expect(fake.calls).toEqual(['connect-read']);
    });
    expect(await h.source.query('RETURN 1', 10, undefined)).toBeNull();
    open?.(fake.session());
    await vi.waitFor(() => {
      expect(h.source.status().state).toBe('ready');
    });
    expect(fake.reads).toStrictEqual([]);
  });

  it('is null after close(), and reads nothing', async () => {
    const h = await ready(FALKOR);
    await h.source.close();
    expect(await h.source.query('RETURN 1', 10, undefined)).toBeNull();
    expect(h.fake.reads).toStrictEqual([]);
  });

  it('is null in the error state (the session is closed), and reads nothing', async () => {
    const h = await ready();
    h.fake.watch().emit({
      kind: 'error',
      seq: 1,
      at: 0,
      error: { kind: 'workspace', path: '/ws', message: 'root-missing: /ws' },
    });
    await vi.waitFor(() => {
      expect(h.fake.calls).toContain('close');
    });
    expect(await h.source.query('RETURN 1', 10, undefined)).toBeNull();
    expect(h.fake.reads).toStrictEqual([]);
  });
});

describe('attachGraph: close() (sabotage #74, #89, #94)', () => {
  it('resolves only after the session has finished closing', async () => {
    const fake = new FakeEngine();
    fake.connect = () =>
      Promise.resolve({
        target: { host: 'h', port: 1, graph: 'g' },
        close: () =>
          new Promise<void>((resolve) => {
            setTimeout(() => {
              fake.calls.push('close');
              resolve();
            }, 30);
          }),
      });
    const h = await attach(FALKOR, fake);
    await vi.waitFor(() => {
      expect(h.source.status().state).toBe('ready');
    });
    await h.source.close();
    expect(fake.calls).toEqual(['connect-read', 'close']);
  });

  it('builds no engine and connects nothing when it comes before the config is read', async () => {
    const h = await attach(FALKOR);
    await h.source.close();
    expect(h.fake.configs).toEqual([]);
    expect(h.fake.calls).toEqual([]);
    expect(h.source.status().state).toBe('starting');
  });

  it('reports nothing that fails after it: the state stays and no error is logged', async () => {
    const fake = new FakeEngine();
    let fail: ((e: Error) => void) | undefined;
    fake.connect = () =>
      new Promise<EngineSession>((_resolve, reject) => {
        fail = reject;
      });
    const h = await attach(FALKOR, fake);
    await vi.waitFor(() => {
      expect(fake.calls).toEqual(['connect-read']);
    });
    const closing = h.source.close();
    fail?.(new Error('refused late'));
    await closing;
    expect(h.source.status()).toMatchObject({ state: 'starting', error: null });
    expect(h.lines.some((l) => l.includes('refused late'))).toBe(false);
  });
});

describe('attachGraph: failures never end anything but the attach', () => {
  it("is error with an EngineError's message as it is (it already carries the remedy)", async () => {
    const fake = new FakeEngine();
    fake.connect = () =>
      Promise.reject(
        new EngineError({
          kind: 'engine-unavailable',
          endpoint: '127.0.0.2:7001',
          message: 'cannot reach 127.0.0.2:7001 (start FalkorDB)',
          remedy: 'start FalkorDB',
        }),
      );
    const h = await attach(FALKOR, fake);
    await vi.waitFor(() => {
      expect(h.source.status().state).toBe('error');
    });
    expect(h.source.status().error).toBe('cannot reach 127.0.0.2:7001 (start FalkorDB)');
    expect(h.lines.some((l) => l.includes('cannot reach 127.0.0.2:7001'))).toBe(true);
    expect(await h.source.read()).toBeNull();
  });

  it("is error with a plain error's message, and String() of a non-Error", async () => {
    const fake = new FakeEngine();
    fake.connect = () => Promise.reject(new Error('ECONNREFUSED'));
    const h = await attach(undefined, fake);
    await vi.waitFor(() => {
      expect(h.source.status()).toMatchObject({ state: 'error', error: 'ECONNREFUSED' });
    });
    const fake2 = new FakeEngine();
    // oxlint-disable-next-line prefer-promise-reject-errors -- the case under test
    fake2.connect = () => Promise.reject('refused');
    const h2 = await attach(undefined, fake2);
    await vi.waitFor(() => {
      expect(h2.source.status()).toMatchObject({ state: 'error', error: 'refused' });
    });
  });

  it('is error with the config error, and builds no engine', async () => {
    const h = await attach('version: 2\n');
    await vi.waitFor(() => {
      expect(h.source.status().state).toBe('error');
    });
    expect(h.source.status().error).toMatch(/version/);
    expect(h.fake.configs).toEqual([]);
  });
});

describe('attachGraph: the real engine, memory store', () => {
  it('indexes, then sees a new file through the watch', async () => {
    const ws = await workspace();
    await writeFile(join(ws, 'a.py'), 'def f():\n    pass\n');
    const source = attachGraph({
      workspace: ws,
      configFile: undefined,
      version: '0.0.1',
      createEngine: (config) => createEngine(config),
      log: () => {},
      now: () => 0,
    });
    sources.push(source);
    await vi.waitFor(
      () => {
        expect(source.status().state).toBe('ready');
      },
      { timeout: 20_000, interval: 50 },
    );
    const first = await source.read();
    expect(first?.nodes.map((n) => n.id)).toContain(fileId('a.py'));
    expect(first?.nodes.map((n) => n.id)).not.toContain(fileId('b.py'));
    expect(source.status().generation).toBe(1);
    await writeFile(join(ws, 'b.py'), 'def g():\n    pass\n');
    await vi.waitFor(
      async () => {
        expect((await source.read())?.nodes.map((n) => n.id)).toContain(fileId('b.py'));
      },
      { timeout: 20_000, interval: 100 },
    );
    expect(source.status().generation).toBeGreaterThan(1);
  }, 60_000);
});

// Sprint 93c (controller decision 304, Q6): analyzeConfig is the analyze of the config attach loaded.
describe('attachGraph: analyzeConfig (sprint 93c)', () => {
  const TUNED = `${MEMORY_TUNED}analyze:\n  rules:\n    hub:\n      enabled: false\n    size:\n      severity: error\n      max_params: 3\n`;

  it('is null before the config is loaded, then the file over the defaults', async () => {
    const h = await attach(TUNED);
    expect(h.source.analyzeConfig()).toBeNull();
    await indexing(h);
    expect(h.source.analyzeConfig()).toStrictEqual({
      rules: {
        ...ANALYZE_DEFAULTS.rules,
        hub: { ...ANALYZE_DEFAULTS.rules.hub, enabled: false },
        size: { ...ANALYZE_DEFAULTS.rules.size, severity: 'error', maxParams: 3 },
      },
    });
  });

  it('is the defaults with no config file', async () => {
    const h = await attach();
    await indexing(h);
    expect(h.source.analyzeConfig()).toStrictEqual(ANALYZE_DEFAULTS);
  });

  it('stays the same object through the error state and after close', async () => {
    const h = await attach(TUNED);
    await indexing(h);
    const loaded = h.source.analyzeConfig();
    expect(loaded).not.toBeNull();
    h.fake.watch().emit({
      kind: 'error',
      seq: 1,
      at: 0,
      error: { kind: 'workspace', path: '/ws', message: 'root-missing: /ws' },
    });
    expect(h.source.status().state).toBe('error');
    expect(h.source.analyzeConfig()).toBe(loaded);
    await h.source.close();
    expect(h.source.analyzeConfig()).toBe(loaded);
  });

  it('is set once the config is loaded, though the engine then fails', async () => {
    const fake = new FakeEngine();
    fake.connect = () => Promise.reject(new Error('ECONNREFUSED'));
    const h = await attach(TUNED, fake);
    await vi.waitFor(() => {
      expect(h.source.status().state).toBe('error');
    });
    expect(h.source.analyzeConfig()).toMatchObject({
      rules: { hub: { enabled: false }, size: { severity: 'error', maxParams: 3 } },
    });
  });

  it('stays null when the config cannot be loaded', async () => {
    const h = await attach('version: 2\n');
    await vi.waitFor(() => {
      expect(h.source.status().state).toBe('error');
    });
    expect(h.source.analyzeConfig()).toBeNull();
  });
});
