// `cpg watch` through run() (U4.2.1 part b, BMO-60), with a scripted engine, a fake inspector, and
// the real engine over a scripted backend. Sources:
// - BMO-60 line 1: the WatchEvent stream, seq dense from 0, closed last, shutdown by the signal.
// - Controller decision 64: index's flags minus --dry-run/--rebuild; the same load(); trailingMs and
//   ceilingMs from the resolved watch.*; unbuilt consumers refused with provenance (exit 2).
// - Decision 65: each event one stdout line, JSON.stringify(event), as it arrives; the stderr lines
//   for ready, warning and batch (the batch line silenced by --quiet); no clock read (I-30).
// - Decision 66: closed signal 130; closed error exits 1 with the error event's CliError; a failed
//   connect is engine-unavailable; run returns after engine.watch resolves and the session closes.
// - Decision 67: --inspect starts the inspector once after ready; each refresh is a full graph at
//   the triggering WatchEvent seq, latest-wins, on the watch's own session; a refresh that throws is
//   a warning; an inspector exiting on its own aborts the watch and exits 1.
// - The sprint 23 design notes: the line formats, the ms rounding, `none`, the eof and missing-closed
//   ends, render-reconciliation against the payload last sent (S23-1), the inspector-end precedence.
// - renderReconciliation's semantics (stale for an older seq; C-EXT I-19).
// - Sprint 26, controller decisions 81, 82 and 84: a batch event carries its deltas and graph seq;
//   --inspect sends a graph at start (cause 'initial') and each batch's deltas as graph-delta lines,
//   then a verification; a delta that does not apply falls back to one graph (cause 'catch-up') at the
//   latest graph seq; the picture is judged as the inspector holds it.
// - Controller decision 165a (sprint 62, BMO-149): as index, verify and analyze do, a root that is not
//   a directory is a workspace error, exit 1, `cpg: workspace root is not a directory: <root>`, with
//   no event line on stdout, no engine built and no session, after the usage and not-built refusals.
// Expected values come from those sources, never from running the code.

import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  CheckResult,
  CpgEngine,
  RescanTrigger,
  EngineConfig,
  EngineDeps,
  EngineSession,
  IndexReport,
  StoreTarget,
  VerifyCheckId,
  WatchEvent,
  WatchFailure,
  WatchRequest,
} from '@cpg/engine';
import { createEngine, DEFAULT_EXCLUDES, DEFAULT_MAX_FILE_SIZE_BYTES } from '@cpg/engine';
import {
  isWorkspacePath,
  makeNodeId,
  type GraphDelta,
  type GraphPayload,
  type RenderReport,
} from '@cpg/model';
import type { RawWatchEvent, WatchBackend, WatchCapabilities } from '@cpg/watch';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import type {
  InspectorExit,
  InspectorHandlers,
  InspectorLine,
  StartInspector,
} from './inspector-process';
import { captureIo, type CapturedIo } from './io';
import { EXIT, run } from './run';

const manifest = { bin: 'cpg', version: '9.8.7' };
const URL = 'http://127.0.0.1:4200/';
const noop = (): void => {};
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 5));
const byText = (a: string, b: string): number => (a < b ? -1 : 1);

// Decision 165a: watch refuses a root that is not a directory, so the scripted-engine cases hand it a
// real one, W (bounded by .git), where they once passed '/w'. The scripted events still name '/w'.
const W = mkdtempSync(join(tmpdir(), 'cpg-cli-watch-w-'));
mkdirSync(join(W, '.git'));
afterAll(() => {
  rmSync(W, { recursive: true, force: true });
});

const roots: string[] = [];
/** A workspace with `.git/` (it bounds the config search) and a.ts; `config` is its cpg.config.yaml. */
async function workspace(config?: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'cpg-cli-watch-'));
  roots.push(root);
  await mkdir(join(root, '.git'));
  await writeFile(join(root, 'a.ts'), 'export const a = 1;\n');
  if (config !== undefined) await writeFile(join(root, 'cpg.config.yaml'), config);
  return root;
}

// ── events ──

const REPORT: IndexReport = {
  root: '/w',
  walk: {
    filesSeen: 9,
    filesIndexed: 7,
    filesExcluded: 1,
    filesUnsupported: 1,
    filesTooLarge: 0,
    filesFailed: 0,
  },
  files: [],
  nodesWritten: 8,
  edgesWritten: 7,
  durationMs: 12.6,
  dryRun: false,
  interrupted: false,
  warnings: ['first warning', 'second warning'],
  target: null,
  consumers: ['memory', 'panel'],
  // BMO-160 1a R3: IndexReport.python is always present; no Python target here.
  python: {
    targets: [],
    newerSyntax: [],
    floorUnknown: [],
    validity: { state: 'off', releases: [] },
  },
  unreadable: [],
};
const READY_LINES = [
  'cpg: warning: first warning',
  'cpg: warning: second warning',
  'cpg: watching /w: indexed 7 files in 13 ms; consumers: memory, panel',
];

const ready = (report = REPORT): WatchEvent => ({
  kind: 'ready',
  seq: 0,
  at: 1000,
  root: '/w',
  report,
  graphSeq: 0,
});
const SRC_A = ((path: string) => {
  if (!isWorkspacePath(path)) throw new Error(path);
  return path;
})('src/a.ts');
/** A delta at `seq` that adds node `id` (a FILE named `id`, as payloadOf makes them). */
const adds = (seq: number, id: string, type = 'FILE'): GraphDelta => ({
  seq,
  file: SRC_A,
  revision_id: '',
  producer: 'filesystem',
  addedNodes: [{ id, type, name: id }],
  addedEdges: [],
  removedNodeIds: [],
});
/** A delta at `seq` that removes node `id`. */
const drops = (seq: number, id: string): GraphDelta => ({
  ...adds(seq, id),
  addedNodes: [],
  removedNodeIds: [id],
});
const batch = (
  seq: number,
  total: number,
  paths = ['src/a.ts'],
  cause: 'live' | 'rescan' = 'live',
  deltas: readonly GraphDelta[] = [],
): WatchEvent => ({
  kind: 'batch',
  seq,
  at: 2000 + seq,
  cause,
  changes: paths
    .filter(isWorkspacePath)
    .map((path) => ({ kind: 'changed', entry: 'file', path, observedAt: 1 })),
  // Post-implementation (sabotage #8): write counts unlike any change count, so a batch line that
  // prints them instead of changes.length fails.
  write: { nodesWritten: 5, edgesWritten: 6, statementCount: 1 },
  latencyMs: { t0_t1: null, t1_t2: 3, t2_t3: total - 3, total },
  deltas,
  graphSeq: deltas.at(-1)?.seq ?? 0,
});
/** A live batch at event seq `seq` of just `deltas`. */
const deltaBatch = (seq: number, ...deltas: GraphDelta[]): WatchEvent =>
  batch(seq, 4, ['src/a.ts'], 'live', deltas);
const warning = (seq: number, message: string): WatchEvent => ({
  kind: 'warning',
  seq,
  at: 3000 + seq,
  message,
});
const failed = (seq: number, error: WatchFailure): WatchEvent => ({
  kind: 'error',
  seq,
  at: 4000 + seq,
  error,
});
const closed = (seq: number, reason: 'signal' | 'error' | 'eof'): WatchEvent => ({
  kind: 'closed',
  seq,
  at: 5000 + seq,
  reason,
});

// ── the scripted engine ──

const CHECK_IDS: readonly VerifyCheckId[] = [
  'filesystem-reconciliation',
  'identity-invariants',
  'id-uniqueness',
  'render-reconciliation',
  'revision-reconciliation',
  'resolution-health',
];
/** verify's checks on its `call`-th call (from 0): round two (review 6) tells the calls apart. */
const verifiedAt = (call: number): readonly CheckResult[] =>
  CHECK_IDS.map((id, i) => ({
    id,
    state: id === 'render-reconciliation' ? 'unavailable' : 'pass',
    observed: call,
    expected: i,
    localisedTo: [],
    asOfSeq: -1,
  }));
const VERIFIED = verifiedAt(0);

/** The store's payload: merge-filesystem allocates no seq, so it is at -1. */
const payloadOf = (...ids: string[]): GraphPayload => ({
  seq: -1,
  nodes: ids.map((id) => ({ id, type: 'FILE', name: id })),
  edges: [],
});
const P2 = payloadOf('n1', 'n2');
const P3 = payloadOf('n1', 'n2', 'n3');

interface Read {
  readonly what: 'verify' | 'inspect';
  readonly session: EngineSession;
  readonly config: unknown;
  readonly expected?: unknown;
}

interface ScriptOptions {
  /** inspect's i-th call returns payloads[i]; the last one repeats. Default: P2. */
  readonly payloads?: readonly GraphPayload[];
  /** The first inspect call waits for it. */
  readonly gate?: Promise<void>;
  /** inspect calls (0-based) that reject with `inspect-boom-<i>`. */
  readonly failInspect?: readonly number[];
  /** Round two (R14): verify calls (0-based) that wait for the gate, and that reject with `verify-boom-<i>`. */
  readonly verifyGate?: { readonly calls: readonly number[]; readonly promise: Promise<void> };
  readonly failVerify?: readonly number[];
  /** Post-implementation (sabotage C#7): inspect calls (0-based) that wait for the gate. */
  readonly inspectGate?: { readonly calls: readonly number[]; readonly promise: Promise<void> };
  /** Default true: an abort emits `closed { signal }` (unless closed was emitted) and resolves. */
  readonly closeOnAbort?: boolean;
  readonly failConnect?: boolean;
  readonly rejectWatch?: Error;
}

function scripted(o: ScriptOptions = {}) {
  const log: string[] = [];
  const requests: WatchRequest[] = [];
  const targets: StoreTarget[] = [];
  const sessions: EngineSession[] = [];
  const reads: Read[] = [];
  let onEvent: ((event: WatchEvent) => void) | undefined;
  let signal: AbortSignal | undefined;
  let finish: (() => void) | undefined;
  let lastSeq = -1;
  let closedSent = false;
  let inspects = 0;
  let verifies = 0;
  releases.push(() => finish?.());

  const emit = (event: WatchEvent): void => {
    lastSeq = event.seq;
    if (event.kind === 'closed') closedSent = true;
    onEvent?.(event);
  };

  const engine: CpgEngine = {
    identity: { name: 'scripted', version: '0', languages: [] },
    connect: (target, opts) => {
      log.push(opts.readOnly ? 'connect:read' : 'connect:write');
      targets.push(target);
      if (o.failConnect === true) return Promise.reject(new Error('refused'));
      const session: EngineSession = {
        target,
        close: () => {
          log.push('close');
          return Promise.resolve();
        },
      };
      sessions.push(session);
      return Promise.resolve(session);
    },
    index: () => Promise.reject(new Error('scripted.index is not driven by these tests')),
    read: () => Promise.reject(new Error('scripted.read is not driven by these tests')),
    doctor: () => Promise.reject(new Error('scripted.doctor is not driven by these tests')),
    watch: (req, cb, sig) => {
      log.push('watch');
      requests.push(req);
      if (o.rejectWatch !== undefined) return Promise.reject(o.rejectWatch);
      onEvent = cb;
      signal = sig;
      return new Promise<void>((done) => {
        finish = () => {
          finish = undefined;
          log.push('watch resolved');
          done();
        };
        if (o.closeOnAbort === false) return;
        const onAbort = (): void => {
          if (!closedSent) emit(closed(lastSeq + 1, 'signal'));
          finish?.();
        };
        if (sig.aborted) onAbort();
        else sig.addEventListener('abort', onAbort, { once: true });
      });
    },
    verify: async (session, config, expected) => {
      reads.push({ what: 'verify', session, config, expected });
      const call = verifies;
      verifies += 1;
      if (o.verifyGate?.calls.includes(call) === true) await o.verifyGate.promise;
      if (o.failVerify?.includes(call) === true) throw new Error(`verify-boom-${String(call)}`);
      return { state: 'pass', checks: verifiedAt(call), consumers: ['memory'], durationMs: 1 };
    },
    inspect: async (session, config) => {
      const i = inspects;
      inspects += 1;
      reads.push({ what: 'inspect', session, config });
      if (i === 0 && o.gate !== undefined) await o.gate;
      if (o.inspectGate?.calls.includes(i) === true) await o.inspectGate.promise;
      if (o.failInspect?.includes(i) === true) throw new Error(`inspect-boom-${String(i)}`);
      const payloads = o.payloads ?? [P2];
      return payloads[Math.min(i, payloads.length - 1)] ?? P2;
    },
    schema: () => {
      throw new Error('scripted.schema is not driven by these tests');
    },
  };
  return {
    engine,
    log,
    requests,
    targets,
    sessions,
    reads,
    emit,
    end: () => finish?.(),
    signal: () => signal,
    inspects: () => inspects,
    verifies: () => verifies,
  };
}
type Scripted = ReturnType<typeof scripted>;

// ── the fake inspector ──

function fakeInspector(o: { failStart?: Error; startGate?: Promise<void> } = {}) {
  const sent: InspectorLine[] = [];
  const handlers: InspectorHandlers[] = [];
  let stops = 0;
  let settle: ((exit: InspectorExit) => void) | undefined;
  const exited = new Promise<InspectorExit>((r) => {
    settle = r;
  });
  const start: StartInspector = async (h) => {
    handlers.push(h);
    if (o.startGate !== undefined) await o.startGate;
    if (o.failStart !== undefined) throw o.failStart;
    return {
      url: URL,
      send: (line: InspectorLine) => void sent.push(line),
      exited,
      stop: async () => {
        stops += 1;
        settle?.({ code: 0, signal: null });
        await exited;
      },
    };
  };
  const report = (seq: number, r: Partial<RenderReport> = {}): void =>
    handlers[0]?.onRenderReport({
      type: 'render-report',
      epoch: 1,
      seq,
      report: {
        payloadNodeCount: 2,
        renderedNodeCount: 2,
        renderedEdgeCount: 0,
        duplicateEdges: 0,
        droppedNodeIds: [],
        frameMs: 3,
        ...r,
      },
    });
  return {
    start,
    sent,
    report,
    starts: () => handlers.length,
    stops: () => stops,
    exit: (exit: InspectorExit) => settle?.(exit),
    graphs: () => sent.flatMap((l) => (l.type === 'graph' ? [l.payload] : [])),
    causes: () => sent.flatMap((l) => (l.type === 'graph' ? [l.cause] : [])),
    deltas: () => sent.flatMap((l) => (l.type === 'graph-delta' ? [l.delta] : [])),
    kinds: () => sent.map((l) => l.type),
    verifications: () => sent.flatMap((l) => (l.type === 'verification' ? [l.report] : [])),
  };
}
type Fake = ReturnType<typeof fakeInspector>;

// ── the harness ──

interface Live {
  readonly io: CapturedIo;
  readonly inspector: Fake;
  readonly done: Promise<number>;
  abort(): void;
  code(): number | undefined;
  ended(): boolean;
}
const lives: Live[] = [];
// Round two (review 12): what afterEach releases (a scripted watch's end, a gate), so a case that
// fails early never leaves run() waiting and teardown never hangs.
const releases: (() => void)[] = [];
const settleFor = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
afterEach(async () => {
  const settling: Promise<unknown>[] = [];
  for (const l of lives.splice(0)) {
    l.abort();
    l.inspector.exit({ code: 0, signal: null });
    settling.push(l.done.catch(noop));
  }
  for (const release of releases.splice(0)) release();
  await Promise.race([Promise.all(settling), settleFor(2000)]);
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

/** A promise the test opens; afterEach opens it too. */
function gated(): { readonly promise: Promise<void>; readonly open: () => void } {
  let open: () => void = noop;
  const promise = new Promise<void>((r) => {
    open = () => r();
  });
  releases.push(() => open());
  return { promise, open: () => open() };
}

interface LiveOptions {
  readonly engine?: CpgEngine;
  readonly deps?: EngineDeps;
  readonly inspector?: Fake;
  readonly noInspector?: boolean;
  readonly configs?: EngineConfig[];
  readonly io?: CapturedIo;
  readonly env?: Record<string, string>;
  readonly rescan?: RescanTrigger;
}

function live(argv: string[], o: LiveOptions = {}): Live {
  const io = o.io ?? captureIo(o.env !== undefined ? { env: o.env } : {});
  const inspector = o.inspector ?? fakeInspector();
  const controller = new AbortController();
  let code: number | undefined;
  let ended = false;
  const done = run(argv, io, {
    manifest,
    createEngine: (config: EngineConfig) => {
      o.configs?.push(config);
      return o.engine ?? createEngine(config, o.deps);
    },
    ...(o.noInspector === true ? {} : { startInspector: inspector.start }),
    ...(o.rescan !== undefined && { rescan: o.rescan }),
    cwd: tmpdir(),
    signal: controller.signal,
  }).finally(() => {
    ended = true;
  });
  void done.then((c) => {
    code = c;
  }, noop);
  const l: Live = {
    io,
    inspector,
    done,
    abort: () => controller.abort(),
    code: () => code,
    ended: () => ended,
  };
  lives.push(l);
  return l;
}

async function until(l: Live, check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if (check()) return;
    if (l.ended()) throw new Error(`run ended before ${what}`);
    // oxlint-disable-next-line no-await-in-loop
    await tick();
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** Starts `cpg watch` on the scripted engine and waits until engine.watch has been called. */
async function watching(argv: string[], s: Scripted, inspector?: Fake): Promise<Live> {
  const l = live(argv, { engine: s.engine, ...(inspector !== undefined && { inspector }) });
  await until(l, () => s.requests.length === 1, 'engine.watch');
  return l;
}

const parsed = (l: Live): unknown[] => l.io.stdout.map((line) => JSON.parse(line) as unknown);
const field = (e: unknown, key: string): unknown =>
  typeof e === 'object' && e !== null ? (Reflect.get(e, key) as unknown) : undefined;
const lastErr = (l: Live): string | undefined => l.io.stderr.at(-1);

// ── decision 64: flags and config ──

describe('cpg watch: flags and config (decision 64)', () => {
  it("--help: index's flags minus --dry-run and --rebuild; --format takes ndjson only", async () => {
    const l = live(['watch', '--help'], { engine: scripted().engine });
    expect(await l.done).toBe(EXIT.OK);
    const usage = l.io.stdout.join('\n');
    expect(usage).toContain('usage: cpg watch [root] [flags]');
    expect(new Set(usage.match(/--[a-z-]+/g))).toEqual(
      new Set(
        ['--workspace', '--config', '--format', '--host', '--port', '--graph'].concat([
          '--inspect',
          '--store',
          '--quiet',
          '--help',
        ]),
      ),
    );
    expect(usage).toContain('--format <ndjson>');
  });

  it.each([
    [['--dry-run'], "Unknown option '--dry-run'"],
    [['--rebuild'], "Unknown option '--rebuild'"],
    [['--format', 'json'], "--format must be one of ndjson, got 'json'"],
  ])('%j is a usage error before any engine', async (flags, message) => {
    const configs: EngineConfig[] = [];
    const s = scripted();
    const l = live(['watch', '/w', ...flags], { engine: s.engine, configs });
    expect(await l.done).toBe(EXIT.USAGE);
    expect(l.io.stderr.join('\n')).toContain(message);
    expect([l.io.stdout, configs, s.log]).toEqual([[], [], []]);
  });

  // Round two (review 1): the built-in include is ['**/*'] (walker defaults); review 9: the walk
  // scope's other keys travel too.
  it.each([
    [
      'a file sets them',
      'version: 1\ninclude: [src/**]\nexclude: [gen/**]\nmax_file_size_bytes: 1234\nwatch: { debounce_ms: 40, ceiling_ms: 300 }\n',
      [['src/**'], [...DEFAULT_EXCLUDES, 'gen/**'], 1234, 40, 300],
    ],
    [
      'the built-ins',
      undefined,
      [['**/*'], DEFAULT_EXCLUDES, DEFAULT_MAX_FILE_SIZE_BYTES, 100, 500],
    ],
  ])(
    'the root, walk scope and window come from the same config as index: %s',
    async (_w, file, expected) => {
      const root = await workspace(file);
      const s = scripted();
      const l = await watching(['watch', root], s);
      const req = s.requests[0];
      const { include, exclude, maxFileSizeBytes, trailingMs, ceilingMs } = req?.config ?? {};
      expect([req?.config.root, include, exclude, maxFileSizeBytes, trailingMs, ceilingMs]).toEqual(
        [root, ...expected],
      );
      expect(req?.session).toBe(s.sessions[0]);
      l.abort();
      expect(await l.done).toBe(EXIT.INTERRUPTED);
    },
  );

  // Round two (review 2, 9): the root and the graph from env, the host and port from flags.
  it('the resolved root and store target reach the one write session; the resolved switches', async () => {
    const root = await workspace();
    const configs: EngineConfig[] = [];
    const s = scripted();
    const l = live(['watch', '--host', 'h', '--port', '7001'], {
      engine: s.engine,
      configs,
      env: { CPG_WORKSPACE: root, CPG_GRAPH: 'eg' },
    });
    await until(l, () => s.requests.length === 1, 'engine.watch');
    expect(s.requests[0]?.config.root).toBe(root);
    expect(s.targets).toEqual([{ host: 'h', port: 7001, graph: 'eg' }]);
    expect(configs).toEqual([
      {
        version: '9.8.7',
        consumers: { inspect: false, store: 'memory', vscode: false },
        tiers: { cfg: true },
      },
    ]);
    l.abort();
    await l.done;
    expect(s.log).toEqual(['connect:write', 'watch', 'watch resolved', 'close']);
  });

  // U5 gate wiring (U5.2.1): `cpg watch . --store falkor` builds the engine with the falkor switch and
  // the store settings, and watches through the one write session the engine opens FalkorDB on.
  it('--store falkor: the engine gets the falkor switch and the store settings; one write session', async () => {
    const root = await workspace(
      'version: 1\nstore: { falkor: { mode: docker, max_rows_per_file: 900 } }\n',
    );
    const configs: EngineConfig[] = [];
    const s = scripted();
    const l = live(['watch', root, '--store', 'falkor'], { engine: s.engine, configs });
    await until(l, () => s.requests.length === 1, 'engine.watch');
    expect(configs).toEqual([
      {
        version: '9.8.7',
        tiers: { cfg: true },
        consumers: { inspect: false, store: 'falkor', vscode: false },
        store: { mode: 'docker', queryTimeoutMs: 30000, maxRowsPerFile: 900 },
      },
    ]);
    expect(s.requests[0]?.session).toBe(s.sessions[0]);
    l.abort();
    expect(await l.done).toBe(EXIT.INTERRUPTED);
    expect(s.log).toEqual(['connect:write', 'watch', 'watch resolved', 'close']);
  });

  it.each([
    [
      'a file with vscode: true',
      [],
      'version: 1\nconsumers: { vscode: true }\n',
      'consumers.vscode true from file <file> (the VS Code extension turns this on itself; nothing in the CLI does)',
    ],
  ])(
    '%s: refused before any engine, with its source (exit 2)',
    async (_w, flags, file, refusal) => {
      const root = await workspace(file);
      const configs: EngineConfig[] = [];
      const l = live(['watch', root, ...flags], { engine: scripted().engine, configs });
      expect(await l.done).toBe(EXIT.USAGE);
      const named = refusal.replace('<file>', join(root, 'cpg.config.yaml'));
      expect([l.io.stderr, configs]).toEqual([[`cpg: not built yet: ${named}`], []]);
    },
  );

  it('--inspect with no inspector wired: exit 2 not built yet, before any engine', async () => {
    const configs: EngineConfig[] = [];
    const l = live(['watch', '/w', '--inspect'], {
      engine: scripted().engine,
      configs,
      noInspector: true,
    });
    expect(await l.done).toBe(EXIT.USAGE);
    expect(lastErr(l)).toMatch(/^cpg: .*watch --inspect.*not built yet/);
    expect(configs).toEqual([]);
  });

  // Round two (review 2, 3): the switch is the resolved one, not the flag.
  it('a file switching inspect on: the engine gets the switch and the inspector starts at ready', async () => {
    const root = await workspace('version: 1\nconsumers: { inspect: true }\n');
    const configs: EngineConfig[] = [];
    const s = scripted();
    const f = fakeInspector();
    const l = live(['watch', root], { engine: s.engine, configs, inspector: f });
    await until(l, () => s.requests.length === 1, 'engine.watch');
    s.emit(ready());
    await until(l, () => f.graphs().length >= 1, 'the first graph');
    expect(configs).toEqual([
      {
        version: '9.8.7',
        consumers: { inspect: true, store: 'memory', vscode: false },
        tiers: { cfg: true },
      },
    ]);
  });

  // Round two (review 9): the same load() as index, its errors and warnings included.
  it('a config error exits 2 before any engine; a loader warning reaches stderr', async () => {
    const bad = await workspace('version: 1\nincludes: [typo]\n');
    const configs: EngineConfig[] = [];
    const refused = live(['watch', bad], { engine: scripted().engine, configs });
    expect(await refused.done).toBe(EXIT.USAGE);
    expect([refused.io.stderr.join('\n'), configs]).toEqual([
      expect.stringContaining('includes'),
      [],
    ]);
    const warned = await workspace('version: 1\nlanguages: { python: false }\n');
    const s = scripted();
    const l = await watching(['watch', warned], s);
    expect(l.io.stderr.join('\n')).toMatch(/^cpg: warning: .*languages/m);
    l.abort();
    expect(await l.done).toBe(EXIT.INTERRUPTED);
  });
});

// ── decision 65: the stream ──

describe('cpg watch: the stream (decision 65)', () => {
  it('each event is one stdout line, JSON.stringify of the event, written as it arrives', async () => {
    const s = scripted();
    const l = await watching(['watch', W], s);
    const events = [ready(), warning(1, 'w1'), batch(2, 9)];
    for (const [i, event] of events.entries()) {
      s.emit(event);
      // synchronously: nothing is buffered behind a promise
      expect(l.io.stdout).toEqual(events.slice(0, i + 1).map((e) => JSON.stringify(e)));
    }
    l.abort();
    expect(await l.done).toBe(EXIT.INTERRUPTED);
    expect(l.io.stdout).toEqual([...events, closed(3, 'signal')].map((e) => JSON.stringify(e)));
  });

  it.each<[string, string[], IndexReport, string[]]>([
    [
      'ready, a warning and a batch',
      [],
      REPORT,
      [
        ...READY_LINES,
        'cpg: warning: 2 path(s) not written',
        'cpg: batch 2: 2 change(s) in 7 ms; consumers: memory, panel',
        'cpg: warning: w3',
      ],
    ],
    [
      '--quiet drops the batch line only',
      ['--quiet'],
      REPORT,
      [...READY_LINES, 'cpg: warning: 2 path(s) not written', 'cpg: warning: w3'],
    ],
    [
      'an empty enabled set is none',
      [],
      { ...REPORT, warnings: [], consumers: [] },
      [
        'cpg: watching /w: indexed 7 files in 13 ms; consumers: none',
        'cpg: warning: 2 path(s) not written',
        'cpg: batch 2: 2 change(s) in 7 ms; consumers: none',
        'cpg: warning: w3',
      ],
    ],
  ])('stderr: %s', async (_w, flags, report, lines) => {
    const s = scripted();
    const l = await watching(['watch', W, ...flags], s);
    const before = l.io.stderr.length;
    s.emit(ready(report));
    s.emit(warning(1, '2 path(s) not written'));
    s.emit(batch(2, 7.4, ['src/a.ts', 'src/b.ts']));
    s.emit(warning(3, 'w3'));
    expect(l.io.stderr.slice(before)).toEqual(lines);
    expect(l.io.stdout).toHaveLength(4);
  });

  it('the CLI reads no clock (I-30)', async () => {
    let reads = 0;
    const io: CapturedIo = { ...captureIo(), now: () => ++reads };
    const s = scripted();
    const l = live(['watch', W], { engine: s.engine, io });
    await until(l, () => s.requests.length === 1, 'engine.watch');
    s.emit(ready());
    s.emit(batch(1, 4));
    l.abort();
    expect(await l.done).toBe(EXIT.INTERRUPTED);
    expect(reads).toBe(0);
  });
});

// ── decision 66: the end ──

describe('cpg watch: the end (decision 66)', () => {
  it('the signal reaches the engine; run returns after watch resolves, then closes the session', async () => {
    const s = scripted({ closeOnAbort: false });
    const l = await watching(['watch', W], s);
    s.emit(ready());
    expect(s.signal()?.aborted).toBe(false);
    l.abort();
    expect(s.signal()?.aborted).toBe(true);
    s.emit(closed(1, 'signal'));
    await tick();
    await tick();
    expect([l.code(), s.log]).toEqual([undefined, ['connect:write', 'watch']]);
    s.end();
    expect(await l.done).toBe(EXIT.INTERRUPTED);
    expect(lastErr(l)).toBe('cpg: interrupted');
    expect(s.log).toEqual(['connect:write', 'watch', 'watch resolved', 'close']);
  });

  it.each<[string, WatchFailure, WatchEvent[]]>([
    ['workspace', { kind: 'workspace', path: '/w', message: 'root-missing: /w is gone' }, []],
    ['engine-rejected', { kind: 'engine-rejected', message: 'the index failed: EACCES' }, []],
    [
      'after ready and a batch',
      { kind: 'workspace', path: '/w/x', message: 'overflow: lost' },
      [ready(), batch(1, 4)],
    ],
  ])(
    'closed { error } after an error event (%s): exit 1 with its message',
    async (_k, error, before) => {
      const s = scripted({ closeOnAbort: false });
      const l = await watching(['watch', W], s);
      for (const event of before) s.emit(event);
      s.emit(failed(before.length, error));
      s.emit(closed(before.length + 1, 'error'));
      s.end();
      expect(await l.done).toBe(EXIT.FAILED);
      expect(lastErr(l)).toBe(`cpg: ${error.message}`);
      // Round two (review 4): printed once, at the end
      expect(l.io.stderr.filter((e) => e.includes(error.message))).toHaveLength(1);
      expect(parsed(l).slice(-2)).toEqual([
        failed(before.length, error),
        closed(before.length + 1, 'error'),
      ]);
      expect(s.log.at(-1)).toBe('close');
    },
  );

  it.each([
    ['closed { error } with no error event', [closed(0, 'error')]],
    ['a watch that resolves with no closed', [ready()]],
  ])('%s exits 1', async (_what, events) => {
    const s = scripted({ closeOnAbort: false });
    const l = await watching(['watch', W], s);
    for (const event of events) s.emit(event);
    const before = l.io.stderr.length;
    s.end();
    expect(await l.done).toBe(EXIT.FAILED);
    // Round two (review 5): the failure itself is printed, not only the ready lines
    expect(l.io.stderr.slice(before)).toEqual([expect.stringMatching(/^cpg: \S/)]);
    expect(s.log.at(-1)).toBe('close');
  });

  it('closed { eof } exits 0', async () => {
    const s = scripted({ closeOnAbort: false });
    const l = await watching(['watch', W], s);
    s.emit(ready());
    s.emit(closed(1, 'eof'));
    s.end();
    expect(await l.done).toBe(EXIT.OK);
  });

  it('a failed connect: exit 1 naming the endpoint, nothing on stdout, no watch', async () => {
    const s = scripted({ failConnect: true });
    const l = live(['watch', W], { engine: s.engine });
    expect(await l.done).toBe(EXIT.FAILED);
    expect(lastErr(l)).toMatch(/^cpg: cannot reach the graph store at 127\.0\.0\.1:6382\/cpg/);
    expect([l.io.stdout, s.log]).toEqual([[], ['connect:write']]);
  });

  it('a watch that rejects (it never should): the session still closes', async () => {
    const s = scripted({ rejectWatch: new Error('watch-boom') });
    const l = live(['watch', W], { engine: s.engine });
    await expect(l.done).rejects.toThrow('watch-boom');
    expect(s.log).toEqual(['connect:write', 'watch', 'close']);
  });
});

// ── decision 67: --inspect ──

const waitingFor = (seq: number): CheckResult => ({
  id: 'render-reconciliation',
  state: 'unavailable',
  observed: 0,
  expected: 0,
  localisedTo: [],
  detail: `no render-report yet: open ${URL}`,
  asOfSeq: seq,
});
const renderOf = (f: Fake, i: number): CheckResult | undefined =>
  f.verifications()[i]?.checks.find((c) => c.id === 'render-reconciliation');
const render = (
  state: CheckResult['state'],
  observed: number,
  expected: number,
  o: Partial<CheckResult> = {},
) => ({
  id: 'render-reconciliation',
  state,
  observed,
  expected,
  localisedTo: [],
  ...o,
});

/** `cpg watch <W> --inspect` after ready, with its first graph sent. */
async function inspecting(s: Scripted, f = fakeInspector()): Promise<{ l: Live; f: Fake }> {
  const l = await watching(['watch', W, '--inspect'], s, f);
  s.emit(ready());
  await until(l, () => f.verifications().length >= 1, 'the first graph and verdict');
  return { l, f };
}

describe('cpg watch --inspect (decision 67)', () => {
  it("starts once, after ready: the store payload at seq 0, its verdict, all on the watch's session", async () => {
    const s = scripted();
    const f = fakeInspector();
    const l = await watching(['watch', W, '--inspect'], s, f);
    await tick();
    expect(f.starts()).toBe(0);
    s.emit(ready());
    await until(l, () => f.sent.length >= 2, 'the first graph and verdict');
    expect(f.sent[0]).toEqual({ type: 'graph', payload: { ...P2, seq: 0 }, cause: 'initial' });
    expect(f.verifications()[0]?.checks).toEqual(
      VERIFIED.map((c) => (c.id === 'render-reconciliation' ? waitingFor(0) : c)),
    );
    // Round two (review 6): decision 23, the worst state and the lowest asOfSeq of the checks
    expect([f.verifications()[0]?.state, f.verifications()[0]?.seq]).toEqual(['unavailable', -1]);
    expect(l.io.stderr).toContain(
      `cpg: inspector at ${URL} (open it in a browser; Ctrl-C stops it)`,
    );
    s.emit(deltaBatch(1, adds(1, 'n3')));
    await until(l, () => f.verifications().length >= 2, 'the delta and its verdict');
    // Round two (review 6): each refresh sends its own verify's checks; sprint 26: a batch's too
    expect(f.verifications()[1]?.checks).toEqual(
      verifiedAt(1).map((c) => (c.id === 'render-reconciliation' ? waitingFor(1) : c)),
    );
    l.abort();
    expect(await l.done).toBe(EXIT.INTERRUPTED);
    expect([f.starts(), f.stops(), s.targets.length]).toEqual([1, 1, 1]);
    expect(
      s.reads
        .map((r) => r.what)
        .toSorted(byText)
        .join(),
    ).toBe('inspect,verify,verify');
    expect(
      s.reads.filter((r) => r.session !== s.sessions[0] || field(r.config, 'root') !== W),
    ).toEqual([]);
    expect(s.reads.filter((r) => r.what === 'verify').map((r) => r.expected)).toEqual([null, null]);
  });

  // Reworked in sprint 26: the picture's seq is the graph seq (decision 82), not the event seq.
  it('the graph seq, not the event seq: ready 0, deltas 1 and 2, a fallback graph at 4', async () => {
    const s = scripted();
    const { l, f } = await inspecting(s);
    s.emit(warning(1, 'w1'));
    s.emit(deltaBatch(2, adds(1, 'n3')));
    s.emit(warning(3, 'w3'));
    s.emit(deltaBatch(4, adds(2, 'n4')));
    s.emit(deltaBatch(5, adds(4, 'n5')));
    await until(l, () => f.graphs().length >= 2, 'the fallback graph');
    expect([f.graphs().map((p) => p.seq), f.deltas().map((d) => d.seq), s.inspects()]).toEqual([
      [0, 4],
      [1, 2],
      2,
    ]);
  });

  it('render-reconciliation is judged against the picture the inspector holds (S23-1)', async () => {
    const s = scripted({ payloads: [P2] });
    const { l, f } = await inspecting(s);
    expect(renderOf(f, 0)).toEqual(waitingFor(0));
    f.report(0);
    await until(l, () => f.verifications().length >= 2, 'the pass at seq 0');
    expect(renderOf(f, 1)).toEqual(render('pass', 2, 2, { asOfSeq: 0 }));
    expect(l.io.stderr).toContain('cpg: render-reconciliation pass');

    s.emit(deltaBatch(1, adds(1, 'n3')));
    await until(l, () => f.verifications().length >= 3, 'delta 1 and its verdict');
    expect([f.graphs().length, f.deltas()]).toEqual([1, [adds(1, 'n3')]]);
    const detail = "render-report at seq 0 lags the payload's seq 1";
    expect(renderOf(f, 2)).toEqual(render('stale', 2, 3, { detail, asOfSeq: 1 }));
    // the page still reporting the old graph changes nothing
    f.report(0);
    await tick();
    expect(f.verifications()).toHaveLength(3);

    f.report(1, { payloadNodeCount: 3, droppedNodeIds: ['n3'] });
    await until(l, () => f.verifications().length >= 4, 'the fail at seq 1');
    const fail = { localisedTo: ['n3'], detail: '2 of 3 payload nodes drawn', asOfSeq: 1 };
    expect(renderOf(f, 3)).toEqual(render('fail', 2, 3, fail));
    f.report(1, { payloadNodeCount: 3, renderedNodeCount: 3 });
    await until(l, () => f.verifications().length >= 5, 'the pass at seq 1');
    expect(renderOf(f, 4)).toEqual(render('pass', 3, 3, { asOfSeq: 1 }));
    // Round two (R7): a re-judged verification carries the batch's verify (call 1), not the start's.
    const others = (i: number) =>
      f.verifications()[i]?.checks.filter((c) => c.id !== 'render-reconciliation');
    expect(others(4)).toEqual(verifiedAt(1).filter((c) => c.id !== 'render-reconciliation'));
  });

  // Reworked in sprint 26: the deltas of batches during a snapshot follow it, then one verify.
  it('deltas that arrive while a snapshot reads wait for it, then follow it in order; stdout never waits', async () => {
    const gate = gated();
    const s = scripted({ gate: gate.promise });
    const f = fakeInspector();
    const l = await watching(['watch', W, '--inspect'], s, f);
    s.emit(ready());
    await until(l, () => s.inspects() === 1, 'the first refresh to read');
    for (const seq of [1, 2, 3]) s.emit(deltaBatch(seq, adds(seq, `n${String(seq + 2)}`)));
    expect(l.io.stdout).toHaveLength(4);
    await tick();
    await tick();
    expect([s.inspects(), f.sent]).toEqual([1, []]);
    gate.open();
    await until(l, () => f.verifications().length >= 2, 'the verify after the deltas');
    await tick();
    await tick();
    expect([f.graphs().map((p) => p.seq), f.deltas().map((d) => d.seq), s.inspects()]).toEqual([
      [0],
      [1, 2, 3],
      1,
    ]);
    expect(f.kinds()).toEqual([
      'graph',
      'verification',
      'graph-delta',
      'graph-delta',
      'graph-delta',
      'verification',
    ]);
  });

  it('a refresh that throws is a warning, and the watch goes on', async () => {
    const s = scripted({ failInspect: [1] });
    const { l, f } = await inspecting(s);
    // Sprint 26: only a delta that does not apply (here a gap) reads the store again.
    s.emit(deltaBatch(1, adds(2, 'n3')));
    const line = 'cpg: warning: inspector refresh at seq 2 failed: inspect-boom-1';
    await until(l, () => l.io.stderr.includes(line), 'the refresh warning');
    s.emit(deltaBatch(2, adds(3, 'n4')));
    await until(l, () => f.graphs().length >= 2, 'graph 3');
    expect(f.graphs().map((p) => p.seq)).toEqual([0, 3]);
    l.abort();
    expect(await l.done).toBe(EXIT.INTERRUPTED);
  });

  // SIGINT is the same Ctrl-C (the process group): 130. Any other exit is the inspector's failure.
  it.each<[InspectorExit, number, string]>([
    [{ code: 3, signal: null }, EXIT.FAILED, 'cpg: the inspector exited unexpectedly (code 3)'],
    [
      { code: null, signal: 'SIGTERM' },
      EXIT.FAILED,
      'cpg: the inspector exited unexpectedly (signal SIGTERM)',
    ],
    [{ code: null, signal: 'SIGINT' }, EXIT.INTERRUPTED, 'cpg: interrupted'],
  ])(
    'the inspector exiting by itself (%j) aborts the watch; after closed: %i',
    async (exit, code, line) => {
      const s = scripted();
      const { l, f } = await inspecting(s);
      f.exit(exit);
      expect(await l.done).toBe(code);
      expect(s.signal()?.aborted).toBe(true);
      expect([lastErr(l), parsed(l).at(-1), s.log.at(-1)]).toEqual([
        line,
        closed(1, 'signal'),
        'close',
      ]);
    },
  );

  it('an inspector that cannot start aborts the watch, then exits 1 naming why', async () => {
    const s = scripted();
    const f = fakeInspector({ failStart: new Error('no free port') });
    const l = await watching(['watch', W, '--inspect'], s, f);
    s.emit(ready());
    expect(await l.done).toBe(EXIT.FAILED);
    expect(s.signal()?.aborted).toBe(true);
    expect(lastErr(l)).toBe('cpg: cannot start the inspector: no free port');
  });

  it('Ctrl-C first: an inspector exit after it keeps 130', async () => {
    const s = scripted({ closeOnAbort: false });
    const { l, f } = await inspecting(s);
    l.abort();
    f.exit({ code: 1, signal: null });
    await tick();
    s.emit(closed(1, 'signal'));
    s.end();
    expect(await l.done).toBe(EXIT.INTERRUPTED);
  });

  it("the watch's own error wins over an inspector exit", async () => {
    const s = scripted({ closeOnAbort: false });
    const { l, f } = await inspecting(s);
    f.exit({ code: 3, signal: null });
    await until(l, () => s.signal()?.aborted === true, 'the abort');
    s.emit(failed(1, { kind: 'workspace', path: '/w', message: 'root-missing: gone' }));
    s.emit(closed(2, 'error'));
    s.end();
    expect(await l.done).toBe(EXIT.FAILED);
    expect(lastErr(l)).toBe('cpg: root-missing: gone');
  });

  it('the inspector is stopped once the watch has resolved, before run returns', async () => {
    const s = scripted({ closeOnAbort: false });
    const { l, f } = await inspecting(s);
    l.abort();
    s.emit(closed(1, 'signal'));
    await tick();
    expect(f.stops()).toBe(0);
    s.end();
    expect(await l.done).toBe(EXIT.INTERRUPTED);
    expect(f.stops()).toBe(1);
  });

  it('a start still pending when the watch ends: run waits for it, then stops it', async () => {
    const start = gated();
    const s = scripted();
    const f = fakeInspector({ startGate: start.promise });
    const l = await watching(['watch', W, '--inspect'], s, f);
    s.emit(ready());
    await until(l, () => f.starts() === 1, 'the start');
    l.abort();
    await tick();
    await tick();
    expect(l.code()).toBeUndefined();
    start.open();
    expect(await l.done).toBe(EXIT.INTERRUPTED);
    expect(f.stops()).toBe(1);
  });

  // Round two (review 7): design note 8's order.
  it('teardown: the queued refresh is dropped; the one in flight ends before the stop and the close', async () => {
    const gate = gated();
    const s = scripted({ gate: gate.promise });
    const f = fakeInspector();
    const l = await watching(['watch', W, '--inspect'], s, f);
    s.emit(ready());
    await until(l, () => s.inspects() === 1, 'the first refresh to read');
    s.emit(deltaBatch(1, adds(1, 'n3')));
    l.abort();
    await until(l, () => s.log.includes('watch resolved'), 'the watch to resolve');
    await tick();
    expect([l.code(), f.stops(), s.log.includes('close')]).toEqual([undefined, 0, false]);
    gate.open();
    expect(await l.done).toBe(EXIT.INTERRUPTED);
    expect([s.inspects(), f.stops(), s.log.at(-1)]).toEqual([1, 1, 'close']);
    // Round two (R8): nothing starts once the watch has resolved: no verify after the snapshot's.
    expect(s.verifies()).toBe(1);
  });

  // Round two (review 8): a refresh takes its seq once the inspector is up (design note 5).
  it('a batch while the start is pending: the first refresh reads at the newest seq', async () => {
    const start = gated();
    const s = scripted();
    const f = fakeInspector({ startGate: start.promise });
    const l = await watching(['watch', W, '--inspect'], s, f);
    s.emit(ready());
    await until(l, () => f.starts() === 1, 'the start');
    s.emit(deltaBatch(1, adds(1, 'n3')));
    start.open();
    await until(l, () => f.graphs().length >= 1, 'the first graph');
    await tick();
    await tick();
    // Sprint 26: the graph read after the batch holds its delta, which is then already applied.
    expect([f.graphs().map((p) => p.seq), s.inspects(), f.deltas()]).toEqual([[1], 1, []]);
    // Post-implementation (sabotage C#5): a delta already in the graph asks for no verify of its own.
    expect(s.verifies()).toBe(1);
  });

  // Post-implementation (sabotage C#1): a snapshot takes its graph seq after its verify, just before
  // it reads, so a batch that lands during the verify is in the graph it shows.
  it("a batch during a snapshot's verify is in the graph it shows: its delta is already applied", async () => {
    const gate = gated();
    const s = scripted({ verifyGate: { calls: [0], promise: gate.promise } });
    const f = fakeInspector();
    const l = await watching(['watch', W, '--inspect'], s, f);
    s.emit(ready());
    await until(l, () => s.verifies() === 1, "the snapshot's verify");
    s.emit(deltaBatch(1, adds(1, 'n3')));
    gate.open();
    await until(l, () => f.graphs().length >= 1, 'the first graph');
    await tick();
    expect([f.graphs().map((p) => p.seq), f.deltas()]).toEqual([[1], []]);
  });

  // Post-implementation (sabotage C#7): while a fallback snapshot reads, a batch waits for it.
  it('a batch during a fallback snapshot waits for it, then follows it', async () => {
    const gate = gated();
    const s = scripted({ payloads: [P2, P3], inspectGate: { calls: [1], promise: gate.promise } });
    const { l, f } = await inspecting(s);
    s.emit(deltaBatch(1, adds(2, 'n4')));
    await until(l, () => s.inspects() === 2, 'the fallback snapshot to read');
    s.emit(deltaBatch(2, adds(3, 'n5')));
    gate.open();
    await until(l, () => f.deltas().length >= 1, 'the delta after it');
    await tick();
    expect([f.graphs().map((p) => p.seq), f.deltas(), s.inspects()]).toEqual([
      [0, 2],
      [adds(3, 'n5')],
      2,
    ]);
  });

  // Post-implementation (sabotage C#9): with no graph shown and none being read, a batch asks for one.
  it('after a first snapshot that failed, the next batch asks for one', async () => {
    const s = scripted({ failInspect: [0] });
    const f = fakeInspector();
    const l = await watching(['watch', W, '--inspect'], s, f);
    s.emit(ready());
    const line = 'cpg: warning: inspector refresh at seq 0 failed: inspect-boom-0';
    await until(l, () => l.io.stderr.includes(line), 'the failed first snapshot');
    s.emit(deltaBatch(1, adds(1, 'n3')));
    await until(l, () => f.graphs().length >= 1, 'a graph');
    expect([f.graphs().map((p) => p.seq), f.causes(), s.inspects()]).toEqual([[1], ['initial'], 2]);
  });

  // Round two (review 8): design note 7, a failure after the signal keeps 130.
  it('a pending start that rejects after Ctrl-C keeps 130', async () => {
    const start = gated();
    const s = scripted();
    const f = fakeInspector({ startGate: start.promise, failStart: new Error('too late') });
    const l = await watching(['watch', W, '--inspect'], s, f);
    s.emit(ready());
    await until(l, () => f.starts() === 1, 'the start');
    l.abort();
    await tick();
    start.open();
    expect(await l.done).toBe(EXIT.INTERRUPTED);
  });

  it("a batch's deltas go out at once, in order, as graph-delta lines, then its verification", async () => {
    const s = scripted();
    const { l, f } = await inspecting(s);
    s.emit(deltaBatch(1, adds(1, 'n3'), drops(2, 'n1')));
    expect(f.deltas()).toEqual([adds(1, 'n3'), drops(2, 'n1')]);
    await until(l, () => f.verifications().length >= 2, 'its verification');
    expect([f.kinds(), s.inspects()]).toEqual([
      ['graph', 'verification', 'graph-delta', 'graph-delta', 'verification'],
      1,
    ]);
    // Judged against what the inspector holds: n2 and n3 at seq 2, none drawn yet.
    f.report(2, { payloadNodeCount: 2, renderedNodeCount: 2 });
    await until(l, () => f.verifications().length >= 3, 'the pass at seq 2');
    expect(renderOf(f, 2)).toEqual(render('pass', 2, 2, { asOfSeq: 2 }));
  });

  // Round two (R9): C-MODEL I-10 through LivePicture.apply: a re-sent delta is skipped, not a gap.
  it('a delta already applied is not sent again and asks for no snapshot', async () => {
    const s = scripted();
    const { l, f } = await inspecting(s);
    s.emit(deltaBatch(1, adds(1, 'n3')));
    s.emit(deltaBatch(2, adds(1, 'n3'), adds(2, 'n4')));
    await until(l, () => s.verifies() >= 2, 'a verify');
    await tick();
    expect([f.deltas(), s.inspects()]).toEqual([[adds(1, 'n3'), adds(2, 'n4')], 1]);
  });

  // Round two (R14 i): one verify in flight, one queued; a snapshot asked for replaces the queued one.
  it('verifies are latest-wins, and a snapshot asked for replaces a queued verify', async () => {
    const gate = gated();
    const s = scripted({ verifyGate: { calls: [1], promise: gate.promise } });
    const { l, f } = await inspecting(s);
    s.emit(deltaBatch(1, adds(1, 'n3')));
    await until(l, () => s.verifies() === 2, 'the batch verify in flight');
    s.emit(deltaBatch(2, adds(2, 'n4')));
    s.emit(deltaBatch(3, adds(3, 'n5')));
    s.emit(deltaBatch(4, adds(9, 'n6')));
    gate.open();
    await until(l, () => f.graphs().length >= 2, 'the catch-up graph');
    await tick();
    await tick();
    expect([s.verifies(), s.inspects(), f.graphs().map((p) => p.seq)]).toEqual([3, 2, [0, 9]]);
  });

  // Round two (R14 ii): a verify that throws is said as a refresh is, and the watch goes on.
  it('a verify that throws is a warning at its graph seq, and the next batch verifies again', async () => {
    const s = scripted({ failVerify: [1] });
    const { l, f } = await inspecting(s);
    s.emit(deltaBatch(1, adds(1, 'n3')));
    const line = 'cpg: warning: inspector refresh at seq 1 failed: verify-boom-1';
    await until(l, () => l.io.stderr.includes(line), 'the verify warning');
    s.emit(deltaBatch(2, adds(2, 'n4')));
    await until(l, () => f.verifications().length >= 2, 'the next verification');
    expect([f.verifications()[1]?.checks[0]?.observed, s.inspects()]).toEqual([2, 1]);
  });

  // Round two (R14 iii): a delta that waited behind a snapshot and gaps after it asks for another.
  it('a waiting delta that does not apply after its snapshot asks for another snapshot', async () => {
    const gate = gated();
    const s = scripted({ gate: gate.promise });
    const f = fakeInspector();
    const l = await watching(['watch', W, '--inspect'], s, f);
    s.emit(ready());
    await until(l, () => s.inspects() === 1, 'the first refresh to read');
    s.emit(deltaBatch(1, adds(5, 'n3')));
    gate.open();
    await until(l, () => f.graphs().length >= 2, 'the second graph');
    expect([f.graphs().map((p) => p.seq), f.causes(), f.deltas()]).toEqual([
      [0, 5],
      ['initial', 'catch-up'],
      [],
    ]);
  });

  it.each([
    ['a gap', adds(2, 'n3'), 2],
    ['a malformed delta', adds(1, 'n1', 'DIRECTORY'), 1],
  ] as const)(
    '%s: one catch-up graph at the graph seq instead, and the next batch goes on from it',
    async (_name, bad, at) => {
      const s = scripted({ payloads: [P2, P3] });
      const { l, f } = await inspecting(s);
      s.emit(deltaBatch(1, bad));
      await until(l, () => f.graphs().length >= 2, 'the catch-up graph');
      s.emit(deltaBatch(2, adds(at + 1, 'n4')));
      await until(l, () => f.deltas().length >= 1, 'the next delta');
      expect([f.graphs().map((p) => p.seq), f.causes(), f.deltas(), s.inspects()]).toEqual([
        [0, at],
        ['initial', 'catch-up'],
        [adds(at + 1, 'n4')],
        2,
      ]);
    },
  );

  it('without inspect nothing starts and nothing is read', async () => {
    const s = scripted();
    const f = fakeInspector();
    const l = await watching(['watch', W], s, f);
    s.emit(ready());
    s.emit(batch(1, 4));
    await tick();
    l.abort();
    await l.done;
    expect([f.starts(), s.reads]).toEqual([0, []]);
  });
});

// ── the real engine over a scripted backend ──

const CAPS: WatchCapabilities = {
  id: 'scripted',
  directoryEvents: 'all',
  moveEvents: 'none',
  reportsErrors: true,
  reportsOverflow: true,
  honoursIgnore: 'none',
  pathCase: 'sensitive',
};

/** A backend the test fires; a created event for `path` after the file is on disk. */
function scriptedBackend() {
  let onEvents: ((events: readonly RawWatchEvent[]) => void) | undefined;
  const backend: WatchBackend = {
    capabilities: CAPS,
    subscribe: (_root, events) => {
      onEvents = events;
      return Promise.resolve({ capabilities: CAPS, close: () => Promise.resolve() });
    },
  };
  const create = async (root: string, path: string): Promise<void> => {
    await writeFile(join(root, path), `export const x = '${path}';\n`);
    onEvents?.([
      { kind: 'created', path: join(root, path), entry: 'file', observedAt: Date.now() },
    ]);
  };
  return { backend, create };
}

const FAST = 'version: 1\nwatch: { debounce_ms: 5, ceiling_ms: 20 }\n';
const idsOf = (p: GraphPayload | undefined): string[] =>
  (p?.nodes ?? []).map((n) => n.id).toSorted(byText);
const fileIds = (...paths: string[]): string[] =>
  paths
    .filter(isWorkspacePath)
    .map((path) => makeNodeId({ form: path === '.' ? 'directory' : 'file', path }))
    .toSorted(byText);

describe('cpg watch over the real engine (I-23, decision 67)', () => {
  it('every line parses; seq dense from 0; the batch holds the new file; closed last; 130', async () => {
    const root = await workspace(FAST);
    const b = scriptedBackend();
    const l = live(['watch', root], { deps: { watchBackend: b.backend } });
    await until(l, () => l.io.stdout.length >= 1, 'ready');
    // Sprint 84 (controller ruling): the new file is a plain b.txt, not b.ts, which now extracts (its
    // code delta would follow the FILE's, graph seq 2). A .txt is one FILE delta, graph seq 1.
    await b.create(root, 'b.txt');
    await until(l, () => l.io.stdout.length >= 2, 'the batch');
    l.abort();
    expect(await l.done).toBe(EXIT.INTERRUPTED);
    const events = parsed(l);
    expect(events.map((e) => [field(e, 'kind'), field(e, 'seq')])).toEqual([
      ['ready', 0],
      ['batch', 1],
      ['closed', 2],
    ]);
    expect(events[0]).toMatchObject({ root });
    expect(events[1]).toMatchObject({
      changes: [{ kind: 'created', entry: 'file', path: 'b.txt' }],
      // Sprint 26 (decisions 81, 82): its delta, on the NDJSON line too.
      deltas: [{ seq: 1, file: 'b.txt', removedNodeIds: [] }],
      graphSeq: 1,
    });
    expect(events[0]).toMatchObject({ graphSeq: 0 });
    expect(events[2]).toMatchObject({ reason: 'signal' });
    expect(l.io.stderr.some((e) => e.startsWith(`cpg: watching ${root}: indexed `))).toBe(true);
    expect(
      l.io.stderr.filter((e) =>
        /^cpg: batch 1: 1 change\(s\) in \d+ ms; consumers: memory$/.test(e),
      ),
    ).toHaveLength(1);
  });

  // Reworked in sprint 26: the store whole at start, then the batch's delta (decision 84).
  it('--inspect: the memory store whole at graph seq 0, then each batch as its deltas', async () => {
    const root = await workspace(FAST);
    // Sprint 84 (controller ruling): TS now extracts, so the workspace's a.ts becomes a plain a.txt
    // (graph 0 stays the FILE tier alone) and the new file is a plain b.txt (one FILE delta, no code).
    await rename(join(root, 'a.ts'), join(root, 'a.txt'));
    const b = scriptedBackend();
    const f = fakeInspector();
    const l = live(['watch', root, '--inspect'], {
      deps: { watchBackend: b.backend },
      inspector: f,
    });
    await until(l, () => f.graphs().length >= 1, 'graph 0');
    expect([f.graphs()[0]?.seq, idsOf(f.graphs()[0])]).toEqual([
      0,
      fileIds('.', 'a.txt', 'cpg.config.yaml'),
    ]);
    await b.create(root, 'b.txt');
    await until(l, () => f.deltas().length >= 1, 'delta 1');
    expect([
      f.graphs().length,
      f.deltas().map((d) => [d.seq, d.file, d.addedNodes[0]?.id]),
    ]).toEqual([1, [[1, 'b.txt', fileIds('b.txt')[0]]]]);
    l.abort();
    expect(await l.done).toBe(EXIT.INTERRUPTED);
    expect(field(parsed(l).at(-1), 'kind')).toBe('closed');
  });

  // U6a.3-3 (decision 102): a .py save is its filesystem delta, then its code delta, both sent as
  // graph-delta lines. The bytes are not python (a hostile save): the MODULE is extracted anyway, and
  // (U6a.2-3) tree-sitter recovers `export = '...'` with `const x` as an ERROR inside the assignment,
  // so Pass A declares the MEMBER `export` and its SYMBOL (no UNKNOWN: the ERROR is no container child).
  it('--inspect: a .py save sends its own delta, then a producer code delta with its MODULE', async () => {
    const root = await workspace(FAST);
    const b = scriptedBackend();
    const f = fakeInspector();
    const l = live(['watch', root, '--inspect'], {
      deps: { watchBackend: b.backend },
      inspector: f,
    });
    await until(l, () => f.graphs().length >= 1, 'graph 0');
    await b.create(root, 'b.py');
    await until(l, () => f.deltas().length >= 2, 'deltas 1 and 2');
    expect(
      f.deltas().map((d) => [d.seq, d.file, d.producer, d.addedNodes.map((n) => n.id)]),
    ).toEqual([
      [1, 'b.py', 'filesystem', fileIds('b.py')],
      [
        2,
        'b.py',
        'code',
        ['file:b.py:MODULE:$root', 'file:b.py:MEMBER:export', '`b.py`/', '`b.py`/export.'],
      ],
    ]);
    l.abort();
    expect(await l.done).toBe(EXIT.INTERRUPTED);
  });
});

// ── sprint 25: the drift crawl (controller decisions 78-80) ──

/** A RescanTrigger the test fires, as main.ts's SIGHUP would. */
function commands() {
  const listeners = new Set<() => void>();
  const trigger: RescanTrigger = {
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
  const fire = (): void => {
    for (const listener of listeners) listener();
  };
  return { trigger, fire, count: () => listeners.size };
}

// Controller decision 264 (sprint 89b): the per-save cascade budget comes from the configuration.
describe('cpg watch: the cascade budget (decision 264)', () => {
  it.each([
    ['the built-in', undefined, 1000],
    ['a file', 'version: 1\nwatch: { cascade_budget_ms: 250 }\n', 250],
    [
      'a file that marks every cascade file stale',
      'version: 1\nwatch: { cascade_budget_ms: 0 }\n',
      0,
    ],
  ])('the request carries watch.cascadeBudgetMs: %s', async (_w, file, ms) => {
    const root = await workspace(file);
    const s = scripted();
    const l = await watching(['watch', root], s);
    expect(s.requests[0]?.config.cascadeBudgetMs).toBe(ms);
    l.abort();
    expect(await l.done).toBe(EXIT.INTERRUPTED);
  });
});

// BMO-160 1a R1: watch is a second front door; it builds its IndexConfig from the same resolved
// config as index, so python.requires_python reaches the engine as pythonRequiresPython (auto: none).
describe('cpg watch: python.requires_python (BMO-160 1a R1)', () => {
  it.each([
    ['the built-in auto', undefined, undefined],
    ['auto in a file', 'version: 1\npython: { requires_python: auto }\n', undefined],
    ['a specifier in a file', 'version: 1\npython: { requires_python: ">=3.13" }\n', '>=3.13'],
  ])('the request carries pythonRequiresPython: %s', async (_w, file, spec) => {
    const root = await workspace(file);
    const s = scripted();
    const l = await watching(['watch', root], s);
    expect(s.requests[0]?.config.pythonRequiresPython).toBe(spec);
    l.abort();
    expect(await l.done).toBe(EXIT.INTERRUPTED);
  });
});

describe('cpg watch: the drift crawl (decisions 78-80)', () => {
  it.each([
    ['the built-in', undefined, 300000],
    ['a file', 'version: 1\nwatch: { rescan_interval_ms: 1234 }\n', 1234],
    ['a file that turns it off', 'version: 1\nwatch: { rescan_interval_ms: 0 }\n', 0],
  ])('the request carries watch.rescanIntervalMs: %s', async (_w, file, ms) => {
    const root = await workspace(file);
    const s = scripted();
    const l = await watching(['watch', root], s);
    expect(s.requests[0]?.config.rescanIntervalMs).toBe(ms);
    l.abort();
    expect(await l.done).toBe(EXIT.INTERRUPTED);
  });

  it('a command reaches the engine after `cpg: rescan requested`; once the engine unsubscribes, a command does nothing', async () => {
    const root = await workspace();
    const s = scripted();
    const t = commands();
    const l = live(['watch', root], { engine: s.engine, rescan: t.trigger });
    await until(l, () => s.requests.length === 1, 'engine.watch');
    expect(t.count()).toBe(0);
    s.emit(ready());
    const heard: number[] = [];
    const off = s.requests[0]?.rescan?.subscribe(() => heard.push(l.io.stderr.length));
    t.fire();
    t.fire();
    off?.();
    t.fire();
    const said = l.io.stderr.slice(READY_LINES.length);
    expect([heard, said, t.count()]).toEqual([
      [READY_LINES.length + 1, READY_LINES.length + 2],
      ['cpg: rescan requested', 'cpg: rescan requested'],
      0,
    ]);
    l.abort();
    expect(await l.done).toBe(EXIT.INTERRUPTED);
  });

  it.each([
    [
      [],
      [
        'cpg: rescan batch 1: 2 change(s) in 13 ms; consumers: memory, panel',
        'cpg: batch 2: 1 change(s) in 4 ms; consumers: memory, panel',
      ],
    ],
    [['--quiet'], []],
  ])(
    'a rescan batch line says so, a live one does not (%j); stdout carries the cause',
    async (flags, lines) => {
      const root = await workspace();
      const s = scripted();
      const l = await watching(['watch', root, ...flags], s);
      s.emit(ready());
      s.emit(batch(1, 13, ['a.ts', 'b.ts'], 'rescan'));
      s.emit(batch(2, 4, ['a.ts']));
      expect(l.io.stderr.slice(READY_LINES.length)).toEqual(lines);
      expect(parsed(l).map((e) => field(e, 'cause'))).toEqual([undefined, 'rescan', 'live']);
      l.abort();
      expect(await l.done).toBe(EXIT.INTERRUPTED);
    },
  );
});

// ── decision 165a: a root that is not a directory ──

describe('cpg watch on a root that is not a directory (decision 165a)', () => {
  it.each([
    ['missing', 'nowhere'],
    ['a file', 'a.ts'],
  ])('%s: exit 1 naming it; no event line, no engine, no session', async (_n, entry) => {
    const root = join(await workspace(), entry);
    const configs: EngineConfig[] = [];
    const s = scripted();
    const l = live(['watch', root], { engine: s.engine, configs });
    // Round two (review d): a scripted watch that starts never ends by itself, so wait for the end
    // or engine.watch, whichever comes first, and fail at once on the second.
    await until(l, () => l.ended() || s.requests.length > 0, 'the end or engine.watch');
    expect(s.requests).toEqual([]);
    expect(await l.done).toBe(EXIT.FAILED);
    expect(l.io.stderr).toEqual([`cpg: workspace root is not a directory: ${root}`]);
    expect([l.io.stdout, configs, s.log]).toEqual([[], [], []]);
  });

  it("the real engine is never built: the CLI's refusal, not the watch's root-missing error", async () => {
    const root = join(await workspace(), 'gone');
    const configs: EngineConfig[] = [];
    const l = live(['watch', root], { configs });
    expect(await l.done).toBe(EXIT.FAILED);
    expect(l.io.stderr).toEqual([`cpg: workspace root is not a directory: ${root}`]);
    expect([l.io.stdout, configs]).toEqual([[], []]);
  });

  // U5.2.1: falkor is built, so the not-built switch is vscode, from a --config file.
  it('a not-built switch on a missing root is still exit 2: the refusal comes first', async () => {
    const ws = await workspace();
    const root = join(ws, 'nowhere');
    const file = join(ws, 'vscode.yaml');
    await writeFile(file, 'version: 1\nconsumers: { vscode: true }\n');
    const configs: EngineConfig[] = [];
    const l = live(['watch', '--config', file, root], { engine: scripted().engine, configs });
    expect(await l.done).toBe(EXIT.USAGE);
    const err = l.io.stderr.join('\n');
    expect(err).toContain('not built yet: consumers.vscode');
    expect(err).not.toContain('not a directory');
    expect(configs).toEqual([]);
  });
});
