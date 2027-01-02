// The extension's flows (controller decisions 28, 35 to 40 and 70 to 74) over real workspaces and a scripted
// engine (decision 75): its `watch` emits what each test says, event by event, and its `inspect` reads the
// disk with a fresh real engine, so a payload is what an engine holding just those files gives. The
// configuration, the host, verify and its scheduler are real; VS Code is fake: the panel, the clock and the
// messages. One group runs the real engine and @parcel/watcher. Expected values: those decisions, C-EXT
// I-12, I-13, I-19 and I-22, 08-verification §3.1, and the doc comments. Sprint 26 (controller decisions
// 82, 83): a scripted batch carries deltas at the next graph seqs, built as filesystemTier builds a FILE;
// the store is read only by a refresh; a gap, a malformed delta or no graph yet falls back to one.

import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ANALYZE_DEFAULTS,
  analyze,
  createEngine,
  type AnalyzeConfig,
  type AnalyzeResult,
  type CpgEngine,
  type EngineConfig,
  type EngineSession,
  type IndexConfig,
  type WatchEvent,
  type WatchRequest,
} from '@cpg/engine';
import {
  applyGraphDelta,
  isWorkspacePath,
  makeNodeId,
  type GraphDelta,
  type GraphNode,
  type GraphPayload,
  type HostToWebview,
  type ThemeSnapshot,
  type VerificationReport,
  type WorkspacePath,
} from '@cpg/model';
import { afterEach, describe, expect, it } from 'vitest';
import type { SourceOpener, WebviewTransport } from './contract';
import type { PanelSurface } from './graph-panel';
import { GraphSession } from './graph-session';
import type { Logger } from './log';
import type { WorkspaceFileSystem } from './workspace-probe';

const directories: string[] = [];
async function directory(spec: Readonly<Record<string, string>> = {}): Promise<string> {
  const at = await mkdtemp(join(tmpdir(), 'graph-session-'));
  directories.push(at);
  // Ends the search for a configuration file; the default excludes keep it out of the graph.
  await mkdir(join(at, '.git'));
  await Promise.all(Object.entries(spec).map(([name, text]) => writeFile(join(at, name), text)));
  return at;
}
/** Every session a test made is disposed and its watches ended, so no watch outlives its test. */
const teardowns: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(teardowns.splice(0).map((teardown) => teardown()));
  await Promise.all(directories.splice(0).map((at) => rm(at, { recursive: true, force: true })));
});

const CONFIG = 'cpg.config.yaml';
// The scripted watch's ready carries a real index()'s report (onDisk), so its warning is index()'s.
// Since U6a.3-3 (decision 110 reversed) the real watch's ready carries that same report; the panel shows
// whichever it is given. Sprint 84: TS now extracts, so a .ts file no longer warns `no extractor`;
// controller ruling: where a test used a .ts as "a file", its stand-in is a plain .txt. A plain file is
// not counted as indexed (walk.filesUnsupported), so a workspace of plain files alone warns this.
const noFilesIndexed = (root: string): string => `no files indexed under ${root}`;
const THEME: ThemeSnapshot = { kind: 'dark', nodeColors: {}, defaultNodeColor: '#999999' };
// U6d.2b (controller decision 162e, stop-list 216): identity-invariants is computed on the panel's payload.
const ALL_PASS = 'pass pass pass pass pass unavailable';
const NOT_DRAWN = 'pass pass pass unavailable pass unavailable';
const READY = { type: 'ready', protocol: 1 };
const STORE = { host: '127.0.0.1', port: 6382, graph: 'cpg' };
/** P109 round two (review 1d, 1e): whether a promise has settled by the next turn of the event loop. */
async function settledYet(promise: Promise<unknown>): Promise<boolean> {
  let done = false;
  promise.then(
    () => (done = true),
    () => (done = true),
  );
  await new Promise<void>((resolve) => {
    setImmediate(resolve);
  });
  return done;
}
const allMicrotasks = () =>
  new Promise<void>((resolve) => {
    setImmediate(resolve);
  });
async function until(done: () => boolean, ms = 5000): Promise<void> {
  const deadline = performance.now() + ms;
  while (!done()) {
    if (performance.now() > deadline) throw new Error('it never happened');
    // oxlint-disable-next-line no-await-in-loop -- real I/O, one tick at a time
    await allMicrotasks();
  }
}

/** A promise the test opens, and one that says the code reached it. */
interface Gate {
  readonly opened: Promise<void>;
  readonly reached: Promise<void>;
  open(): void;
  reach(): void;
}
const nothing = (): void => undefined;
function gate(): Gate {
  const held = { open: nothing, reach: nothing };
  const opened = new Promise<void>((resolve) => {
    held.open = resolve;
  });
  const reached = new Promise<void>((resolve) => {
    held.reach = resolve;
  });
  return { opened, reached, open: () => held.open(), reach: () => held.reach() };
}

/** What a fresh engine indexes of the disk now: its report, and the graph it then holds. */
async function onDisk(engineConfig: EngineConfig, config: IndexConfig) {
  const engine = createEngine(engineConfig);
  const session = await engine.connect(STORE, { readOnly: false });
  try {
    const { signal } = new AbortController();
    const report = await engine.index(
      { config, session, resumeFrom: null },
      () => undefined,
      signal,
    );
    return { report, payload: await engine.inspect(session, config) };
  } finally {
    await session.close();
  }
}

const NO_LATENCY = { t0_t1: null, t1_t2: 0, t2_t3: 0, total: 0 };

// ── deltas as the engine builds them for one top-level file (filesystemTier's FILE, decision 81) ──
type DeltaBody = Omit<GraphDelta, 'seq'>;
const LANGUAGES: Readonly<Record<string, string>> = { ts: 'typescript', py: 'python' };
const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');
function wp(path: string): WorkspacePath {
  if (!isWorkspacePath(path)) throw new Error(`not a WorkspacePath: ${path}`);
  return path;
}
const fileId = (path: string): string => makeNodeId({ form: 'file', path: wp(path) });
const dirId = (path: string): string => makeNodeId({ form: 'directory', path: wp(path) });
const ROOT_ID = dirId('.');
/** What an index of a Python file says here: this test's engine is not told where ty is. */
const TY_UNAVAILABLE =
  'warning: CPG: ty unavailable: this host does not look for ty; Python resolves with python-path. Install it with `uv tool install ty==1.5.0`, or set CPG_TY to its path';
const base = (path: string): string => path.slice(path.lastIndexOf('/') + 1);
const parentId = (path: string): string =>
  dirId(path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '.');
function fileNode(path: string, text: string): GraphNode {
  const language = LANGUAGES[path.slice(path.lastIndexOf('.') + 1)];
  const revision = sha256(text);
  const data = { path, name: base(path), content_hash: revision, revision_id: revision };
  return {
    id: fileId(path),
    type: 'FILE',
    name: base(path),
    data: language === undefined ? data : { ...data, language },
  };
}
const delta = (file: string, over: Partial<DeltaBody>): DeltaBody => ({
  file: wp(file),
  revision_id: '',
  producer: 'filesystem',
  addedNodes: [],
  addedEdges: [],
  removedNodeIds: [],
  ...over,
});
/** A created file: its node, attached to its parent directory. */
const created = (path: string, text: string): DeltaBody =>
  delta(path, {
    revision_id: sha256(text),
    addedNodes: [fileNode(path, text)],
    addedEdges: [{ source: parentId(path), target: fileId(path), type: 'HAS_ENTRY' }],
  });
/** A created directory: its node, attached to its parent. */
const folder = (path: string): DeltaBody =>
  delta(path, {
    addedNodes: [
      {
        id: dirId(path),
        type: 'DIRECTORY',
        name: base(path),
        data: { path, name: base(path), status: 'ready' },
      },
    ],
    addedEdges: [{ source: parentId(path), target: dirId(path), type: 'HAS_ENTRY' }],
  });
/** A rename: the old path's node goes, the new one arrives attached (one delta, the new path's). */
const moved = (path: string, from: string, text: string): DeltaBody => ({
  ...created(path, text),
  removedNodeIds: [fileId(from)],
});
/** A changed file: its node again, no link (S26-1). */
const changed = (path: string, text: string): DeltaBody =>
  delta(path, { revision_id: sha256(text), addedNodes: [fileNode(path, text)] });
const deleted = (path: string): DeltaBody => delta(path, { removedNodeIds: [fileId(path)] });
/** The root re-added as it is: the graph moves on, and nothing in it changes. */
const TOUCH: DeltaBody = delta('.', {
  addedNodes: [
    { id: ROOT_ID, type: 'DIRECTORY', name: '.', data: { path: '.', name: '.', status: 'ready' } },
  ],
});

/** One engine.watch, driven by the test. Its events' seqs are dense from 0, as the engine's (C-CLI I-23). */
class ScriptedWatch {
  ended = false;
  readonly done: Promise<void>;
  private next = 0;
  /** The graph seq (decision 82): 0 at ready, one more per delta. */
  private graphSeq = 0;
  private closed = false;
  private finish: () => void = () => undefined;

  constructor(
    readonly n: number,
    readonly request: WatchRequest,
    readonly signal: AbortSignal,
    private readonly onEvent: (event: WatchEvent) => void,
    private readonly engineConfig: EngineConfig,
    /** When set, an abort or a failure leaves the watch running until `end`. */
    private readonly holdEnd: boolean,
    private readonly log: string[],
  ) {
    this.done = new Promise<void>((resolve) => {
      this.finish = resolve;
    });
    signal.addEventListener('abort', () => {
      if (this.holdEnd || this.closed) return;
      this.close('signal');
      this.end();
    });
  }

  /** `ready` with the report of an index of the disk now; `warnings` replaces the report's. */
  async ready(warnings?: readonly string[]): Promise<void> {
    const { report } = await onDisk(this.engineConfig, this.request.config);
    const seq = this.seq();
    const { root } = this.request.config;
    const sent = warnings === undefined ? report : { ...report, warnings };
    this.onEvent({ kind: 'ready', seq, at: seq, root, report: sent, graphSeq: 0 });
  }

  /** A batch of `deltas`, each at the next graph seq; its graphSeq is the last one's. */
  batch(deltas: readonly DeltaBody[] = [TOUCH], cause: 'live' | 'rescan' = 'live'): void {
    const seq = this.seq();
    const stamped = deltas.map((body): GraphDelta => {
      this.graphSeq += 1;
      return { ...body, seq: this.graphSeq };
    });
    const write = { nodesWritten: 1, edgesWritten: 1, statementCount: 1 };
    const event = { kind: 'batch', seq, at: seq, cause, changes: [], write } as const;
    this.onEvent({ ...event, latencyMs: NO_LATENCY, deltas: stamped, graphSeq: this.graphSeq });
  }

  /** Round two (R13): a batch re-sending deltas already sent, at their own seqs (at-least-once). */
  replay(deltas: readonly GraphDelta[]): void {
    const seq = this.seq();
    const write = { nodesWritten: 1, edgesWritten: 1, statementCount: 1 };
    const event = { kind: 'batch', seq, at: seq, cause: 'live', changes: [], write } as const;
    this.onEvent({ ...event, latencyMs: NO_LATENCY, deltas, graphSeq: this.graphSeq });
  }

  /** A batch whose first delta is a graph seq past the next, as if one were lost: a gap. */
  gap(deltas: readonly DeltaBody[] = [TOUCH]): void {
    this.graphSeq += 1;
    this.batch(deltas);
  }

  warning(message: string): void {
    const seq = this.seq();
    this.onEvent({ kind: 'warning', seq, at: seq, message });
  }

  /** `error` then `closed { reason: 'error' }`; the watch then resolves, unless it is held. */
  fail(message: string): void {
    const seq = this.seq();
    this.onEvent({ kind: 'error', seq, at: seq, error: { kind: 'engine-rejected', message } });
    this.close('error');
    if (!this.holdEnd) this.end();
  }

  close(reason: 'signal' | 'error'): void {
    this.closed = true;
    const seq = this.seq();
    this.onEvent({ kind: 'closed', seq, at: seq, reason });
  }

  /** watch() resolves. */
  end(): void {
    if (this.ended) return;
    this.ended = true;
    this.log.push(`resolved ${String(this.n)}`);
    this.finish();
  }

  private seq(): number {
    const seq = this.next;
    this.next += 1;
    return seq;
  }
}

interface Disk {
  readonly listed: string[];
  readonly read: string[];
  hold: Gate | undefined;
}
const diskFileSystem = (root: string, disk: Disk): WorkspaceFileSystem => ({
  readDirectory: async (path) => {
    disk.listed.push(path);
    const { hold } = disk;
    if (hold !== undefined) {
      hold.reach();
      await hold.opened;
    }
    return (await readdir(join(root, path), { withFileTypes: true })).map(
      (entry) => [entry.name, entry.isDirectory() ? 2 : 1] as const,
    );
  },
  size: async (path) => (await stat(join(root, path))).size,
  readFile: async (path) => {
    const bytes = await readFile(join(root, path));
    disk.read.push(path);
    return bytes;
  },
});

class FakeSurface implements PanelSurface {
  html = '';
  revealed = 0;
  disposed = 0;
  /** P109: how often it was shown the idle page. */
  idled = 0;
  readonly posted: HostToWebview[] = [];
  private handler: (message: unknown) => void = () => undefined;
  private closed: () => void = () => undefined;
  readonly transport: WebviewTransport = {
    cspSource: 'https://csp.example',
    post: (message) => {
      this.posted.push(message);
      if (message.type === 'graph') this.log?.push(`graph ${stamp(message)}`);
    },
    onMessage: (handler) => {
      this.handler = handler;
      return { dispose: () => undefined };
    },
  };
  constructor(private readonly log?: string[]) {}
  asUri(path: string): string {
    return `webview:${path}`;
  }
  setHtml(html: string): void {
    this.html = html;
  }
  reveal(): void {
    this.revealed += 1;
  }
  idle(): void {
    this.idled += 1;
  }
  onDidDispose(listener: () => void) {
    this.closed = listener;
    return { dispose: () => undefined };
  }
  dispose(): void {
    this.disposed += 1;
    this.closed();
  }
  send(message: unknown): void {
    this.handler(message);
  }
  /** What the page holds: the latest graph, with every delta posted after it applied (sprint 26). */
  picture(): { readonly epoch: number; readonly seq: number; readonly payload: GraphPayload } {
    const graph = this.graphs.at(-1);
    if (graph?.type !== 'graph') throw new Error('the page has no graph');
    let { payload } = graph;
    for (const message of this.posted.slice(this.posted.indexOf(graph) + 1)) {
      if (message.type !== 'graph-delta') continue;
      const result = applyGraphDelta(payload, message.delta);
      if (result.outcome === 'applied') payload = result.payload;
    }
    return { epoch: graph.epoch, seq: payload.seq, payload };
  }
  /** The page draws what it holds, whole. */
  draw(over: Readonly<Record<string, number>> = {}): void {
    const { epoch, seq, payload } = this.picture();
    const count = payload.nodes.length;
    this.send({
      type: 'render-report',
      epoch,
      seq,
      report: {
        payloadNodeCount: count,
        renderedNodeCount: count,
        renderedEdgeCount: 0,
        duplicateEdges: 0,
        droppedNodeIds: [],
        frameMs: 1,
        ...over,
      },
    });
  }
  get graphs(): HostToWebview[] {
    return this.posted.filter((message) => message.type === 'graph');
  }
  get verifications(): HostToWebview[] {
    return this.posted.filter((message) => message.type === 'verification');
  }
}

/** `<epoch>/<seq>` of a message. */
function stamp(message: HostToWebview): string {
  return message.type === 'theme' ? 'theme' : `${String(message.epoch)}/${String(message.seq)}`;
}

/** C-EXT OQ-5 as amended by R10 (2026-12-20): an automatic verify waits 30 s after the last change. */
const IDLE = 30_000;

interface SetUp {
  readonly root?: string | undefined;
  /** Changes one engine, by the order it was made in (from 1). */
  readonly engine?: (n: number) => Partial<CpgEngine>;
  /** The real engine's watch, not the script's (with its connect still recorded). */
  readonly real?: boolean;
  readonly holdEnd?: boolean;
  /** Which inspect calls (from 1) reject with `disk on fire`. */
  readonly inspectFails?: (call: number) => boolean;
  readonly opener?: SourceOpener;
  readonly closeFails?: boolean;
  readonly onReport?: (report: VerificationReport) => void;
  readonly onAnalysis?: (result: AnalyzeResult | undefined) => void;
  readonly analyze?: (payload: GraphPayload, config: AnalyzeConfig) => AnalyzeResult;
  readonly log?: Logger;
  readonly grammarDir?: string;
  readonly runtimeDir?: string;
  /** P109: which createPanel calls (from 1) are refused: the promise each answers with, which rejects. */
  readonly panelFails?: (call: number) => Promise<never> | undefined;
  /** R10: GraphSessionOptions.focused and viewVisible. */
  readonly focused?: boolean;
  readonly viewVisible?: boolean;
}

function setUp(over: SetUp = {}) {
  /** What happened, in order: connect, watch, graph, resolved, close, and the messages. */
  const log: string[] = [];
  const messages: string[] = [];
  const reports: VerificationReport[] = [];
  const analyses: (AnalyzeResult | undefined)[] = [];
  const panels: FakeSurface[] = [];
  let refusals = 0;
  const engines: EngineConfig[] = [];
  const connects: unknown[] = [];
  const sessions: EngineSession[] = [];
  const closes: number[] = [];
  const watched: ScriptedWatch[] = [];
  /** The engine of each inspect call when it starts, and when it has its answer. */
  const inspected: number[] = [];
  const answered: number[] = [];
  const inspectHolds: Gate[] = [];
  /** The directories verify listed (a run starts by listing '.') and the files it read. */
  const disk: Disk = { listed: [], read: [], hold: undefined };
  const timers: { ms: number; callback: () => void; cancelled: boolean }[] = [];
  const say = (text: string) => {
    messages.push(text);
    log.push(text);
  };

  const session = new GraphSession({
    root: over.root,
    version: '9.8.7',
    ...(over.grammarDir === undefined ? {} : { grammarDir: over.grammarDir }),
    ...(over.runtimeDir === undefined ? {} : { runtimeDir: over.runtimeDir }),
    createEngine: (config) => {
      engines.push(config);
      const n = engines.length;
      // U5.2.1: consumers.store falkor opens FalkorDB on connect; none runs here (nothing dials a port).
      const real = createEngine(config, {
        openFalkor: () => Promise.reject(new Error('no FalkorDB in this test')),
      });
      const connect: CpgEngine['connect'] = async (target, opts) => {
        connects.push([target, opts]);
        const opened = await real.connect(target, opts);
        log.push(`connect ${String(n)}`);
        const made: EngineSession = {
          ...opened,
          close: async () => {
            closes.push(n);
            log.push(`close ${String(n)}`);
            await opened.close();
            if (over.closeFails === true) throw new Error('stuck');
          },
        };
        sessions.push(made);
        return made;
      };
      if (over.real === true) return { ...real, connect };
      const scripted: Partial<CpgEngine> = {
        connect,
        watch: (request, onEvent, signal) => {
          log.push(`watch ${String(n)}`);
          const hold = over.holdEnd === true;
          const watch = new ScriptedWatch(n, request, signal, onEvent, config, hold, log);
          watched.push(watch);
          return watch.done;
        },
        inspect: async (_session, scope) => {
          inspected.push(n);
          const call = inspected.length;
          const hold = inspectHolds.shift();
          if (hold !== undefined) {
            hold.reach();
            await hold.opened;
          }
          try {
            if (over.inspectFails?.(call) === true) throw new Error('disk on fire');
            return (await onDisk(config, scope)).payload;
          } finally {
            answered.push(n);
          }
        },
      };
      return { ...real, ...scripted, ...over.engine?.(n) };
    },
    fileSystem: diskFileSystem(over.root ?? tmpdir(), disk),
    opener: over.opener ?? { open: () => Promise.resolve() },
    theme: THEME,
    createPanel: () => {
      const refused = over.panelFails?.(panels.length + refusals + 1);
      if (refused !== undefined) {
        refusals += 1;
        return refused;
      }
      const panel = new FakeSurface(log);
      panels.push(panel);
      return panel;
    },
    pageDirectory: join(over.root ?? tmpdir(), 'page'),
    after: (ms, callback) => {
      const timer = { ms, callback, cancelled: false };
      timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
    onReport: (report) => {
      reports.push(report);
      over.onReport?.(report);
    },
    onAnalysis: (result) => {
      analyses.push(result);
      over.onAnalysis?.(result);
    },
    ...(over.analyze === undefined ? {} : { analyze: over.analyze }),
    showWarning: (text) => say(`warning: ${text}`),
    showError: (text) => say(`error: ${text}`),
    ...(over.log === undefined ? {} : { log: over.log }),
    ...(over.focused === undefined ? {} : { focused: over.focused }),
    ...(over.viewVisible === undefined ? {} : { viewVisible: over.viewVisible }),
  });
  teardowns.push(async () => {
    session.dispose();
    for (const watch of watched) watch.end();
    await until(() => closes.length >= sessions.length);
  });

  /** The n-th panel made (from 0); a test that talks to one that is not there fails (review a4). */
  const page = (n = 0): FakeSurface => {
    const panel = panels[n];
    if (panel === undefined) throw new Error(`panel ${String(n)} was not made`);
    return panel;
  };
  /** The n-th watch started (from 1), once it is. */
  const watching = async (n: number): Promise<ScriptedWatch> => {
    await until(() => watched.length >= n);
    const watch = watched[n - 1];
    if (watch === undefined) throw new Error(`watch ${String(n)} was not started`);
    return watch;
  };
  /** cpg.openGraph, its watch's ready, then the first panel's page ready. */
  const opened = async (warnings?: readonly string[]): Promise<ScriptedWatch> => {
    const opening = session.openGraph();
    const watch = await watching(watched.length + 1);
    await watch.ready(warnings);
    await opening;
    page().send(READY);
    return watch;
  };
  /** Holds the next inspect call until the gate opens. */
  const holdInspect = (): Gate => {
    const held = gate();
    inspectHolds.push(held);
    return held;
  };
  /** Holds every listing of the workspace, so a verify run waits, until the gate opens. */
  const holdListing = (): Gate => {
    const held = gate();
    disk.hold = held;
    return held;
  };
  /** Fires the one pending timer and waits for its run's report. */
  const scheduledRun = async () => {
    const due = pending(timers);
    if (due.length !== 1) throw new Error(`${String(due.length)} timers are pending`);
    const before = reports.length;
    for (const timer of due) {
      timer.cancelled = true;
      timer.callback();
    }
    await until(() => reports.length > before);
    return due.map((timer) => timer.ms);
  };
  const verified = async () => {
    const before = reports.length;
    await session.verify();
    await until(() => reports.length > before);
    return states(reports.at(-1));
  };
  return {
    session,
    log,
    messages,
    reports,
    analyses,
    panels,
    engines,
    connects,
    sessions,
    closes,
    watched,
    inspected,
    answered,
    listed: disk.listed,
    read: disk.read,
    timers,
    page,
    watching,
    opened,
    holdInspect,
    holdListing,
    scheduledRun,
    verified,
  };
}

function states(report: VerificationReport | undefined): string {
  return (report?.checks ?? []).map((check) => check.state).join(' ');
}
const names = (message: HostToWebview | undefined): string[] =>
  message?.type === 'graph'
    ? message.payload.nodes.map((node) => node.name ?? '').toSorted()
    : ['no graph'];
/** `<epoch>/<seq>` of each graph a page was sent. */
const stamps = (page: FakeSurface): string[] => page.graphs.map(stamp);
/** `<epoch>/<seq> <file>` of each graph-delta a page was sent. */
const deltasOf = (page: FakeSurface): string[] =>
  page.posted.flatMap((m) => (m.type === 'graph-delta' ? [`${stamp(m)} ${m.delta.file}`] : []));
function pending<T extends { readonly cancelled: boolean }>(timers: readonly T[]): T[] {
  return timers.filter((timer) => !timer.cancelled);
}

describe('cpg.openGraph starts one watch (decision 70)', () => {
  it.each([
    ["the file's window", 'version: 1\nwatch: { debounce_ms: 37, ceiling_ms: 412 }\n', 37, 412],
    ['the default window', undefined, 100, 500],
  ] as const)(
    'on a new engine and connection, with the configuration and %s',
    async (_what, file, trailingMs, ceilingMs) => {
      const spec = file === undefined ? { 'a.ts': 'a' } : { 'a.ts': 'a', [CONFIG]: file };
      const root = await directory(spec);
      const s = setUp({ root });
      void s.session.openGraph();
      const watch = await s.watching(1);
      expect(s.engines).toEqual([
        {
          version: '9.8.7',
          consumers: { inspect: false, store: 'memory', vscode: true },
          tiers: { cfg: true },
        },
      ]);
      expect(s.connects).toEqual([[STORE, { readOnly: false }]]);
      expect(watch.request.session).toBe(s.sessions[0]);
      expect(watch.request.config).toMatchObject({
        root,
        trailingMs,
        ceilingMs,
        consumers: { vscode: true },
      });
      expect([watch.signal.aborted, s.closes]).toEqual([false, []]);
    },
  );

  // L2d (controller decision 256): the file's tier switch builds the engine, as at the CLI.
  it('a file turning the statement tier off builds the engine with tiers cfg false', async () => {
    const root = await directory({ 'a.ts': 'a', [CONFIG]: 'version: 1\ntiers: { cfg: false }\n' });
    const s = setUp({ root });
    void s.session.openGraph();
    await s.watching(1);
    expect(s.engines).toEqual([
      {
        version: '9.8.7',
        consumers: { inspect: false, store: 'memory', vscode: true },
        tiers: { cfg: false },
      },
    ]);
  });

  // Controller decision 112: the grammar folder of the extension's install reaches the engine.
  it('gives the engine the grammarDir it was given, and none when it was given none', async () => {
    const root = await directory({ 'a.ts': 'a' });
    const grammarDir = '/install/apps/vscode/dist/grammars';
    const given = setUp({ root, grammarDir });
    void given.session.openGraph();
    await given.watching(1);
    const none = setUp({ root });
    void none.session.openGraph();
    await none.watching(1);
    const consumers = { inspect: false, store: 'memory', vscode: true };
    expect(given.engines).toEqual([
      { version: '9.8.7', consumers, grammarDir, tiers: { cfg: true } },
    ]);
    expect(none.engines.map((config) => Object.hasOwn(config, 'grammarDir'))).toEqual([false]);
  });

  // Stop-list 192: the folder of web-tree-sitter's own runtime in the install reaches the engine too.
  it('gives the engine the runtimeDir it was given, and none when it was given none', async () => {
    const root = await directory({ 'a.ts': 'a' });
    const runtimeDir = '/install/apps/vscode/dist/runtime';
    const given = setUp({ root, runtimeDir });
    void given.session.openGraph();
    await given.watching(1);
    // Round two (review 4): an empty folder is passed on, for the parse service to refuse.
    const blank = setUp({ root, runtimeDir: '' });
    void blank.session.openGraph();
    await blank.watching(1);
    const none = setUp({ root });
    void none.session.openGraph();
    await none.watching(1);
    const consumers = { inspect: false, store: 'memory', vscode: true };
    expect(given.engines).toEqual([
      { version: '9.8.7', consumers, runtimeDir, tiers: { cfg: true } },
    ]);
    expect(blank.engines).toEqual([
      { version: '9.8.7', consumers, runtimeDir: '', tiers: { cfg: true } },
    ]);
    expect(none.engines.map((config) => Object.hasOwn(config, 'runtimeDir'))).toEqual([false]);
  });

  it('resolves once ready is a graph: an initial snapshot at seq 0, a new epoch, then the warnings', async () => {
    // Sprint 84 (controller ruling): a.ts became a.txt. With b.py indexed the real report warns nothing,
    // so ready is given one warning of its own, to keep "then the warnings".
    const root = await directory({ 'a.txt': 'a', 'b.py': 'b' });
    const s = setUp({ root });
    let done = false;
    const opening = s.session.openGraph().then(() => {
      done = true;
    });
    const watch = await s.watching(1);
    s.page().send(READY);
    await allMicrotasks();
    expect([done, s.page().graphs]).toEqual([false, []]);
    await watch.ready(['ready warns']);
    await opening;
    expect(s.page().posted.map(({ type, epoch }) => `${type}@${String(epoch)}`)).toEqual([
      'theme@0',
      'graph@1',
    ]);
    // U6a.3-2: b.py's MODULE `b` and its module SYMBOL, which has no name
    expect([stamps(s.page()), names(s.page().graphs[0])]).toEqual([
      ['1/0'],
      ['', '.', 'a.txt', 'b', 'b.py'],
    ]);
    expect(s.log.slice(-2)).toEqual(['graph 1/0', 'warning: CPG: ready warns']);
    // Sabotage: the page directory is the one asked for.
    expect([s.panels.length, s.page().html]).toEqual([
      1,
      expect.stringContaining(join(root, 'page', 'graph.js')),
    ]);
  });

  // Sprint 84 (U6b, controller's request): a TypeScript file has a code tier like a python one, so the
  // indexed graph the panel is sent holds its MODULE, its METHOD and PARAM, their SYMBOLs and the edges
  // between them, and nothing is said. Expected values: the sprint brief's facts and walk.ts's contract
  // (a METHOD's SYMBOL kind is `function` in the MODULE).
  // L6.2b (decision 326d): and f's statement tier, TypeScript's from CPG layers phase 5.
  it("the indexed graph the panel gets holds a .ts file's MODULE, METHOD and statement tier, and warns nothing", async () => {
    const text = 'export function f(x: number) { return x; }\n';
    const root = await directory({ 'f.ts': text });
    const s = setUp({ root });
    await s.opened();
    const graph = s.page().graphs[0];
    if (graph?.type !== 'graph') throw new Error('the page has no graph');
    const { nodes, edges } = graph.payload;
    const node = (id: string): GraphNode | undefined => nodes.find((n) => n.id === id);
    expect(nodes.map(({ id }) => id).toSorted()).toEqual(
      [
        'dir:.',
        'file:f.ts',
        'file:f.ts:MODULE:$root',
        'file:f.ts:METHOD:f',
        'file:f.ts:PARAM:f.x',
        'file:f.ts:METHOD_RETURN:f',
        'file:f.ts:RETURN:f:0',
        '`f.ts`/',
        '`f.ts`/f().',
      ].toSorted(),
    );
    const revision = sha256(text);
    expect(node('file:f.ts:MODULE:$root')).toMatchObject({
      type: 'MODULE',
      name: 'f',
      data: { file: 'f.ts', name: 'f', range: '1:0-2:0', revision_id: revision, status: 'ready' },
    });
    expect(node('file:f.ts:METHOD:f')).toMatchObject({
      type: 'METHOD',
      name: 'f',
      data: {
        file: 'f.ts',
        revision_id: revision,
        name: 'f',
        kind: 'function',
        exported: true,
        async: false,
        params_count: 1,
        signature: 'f(x: number)',
      },
    });
    expect(node('file:f.ts:PARAM:f.x')).toMatchObject({
      type: 'PARAM',
      data: { name: 'x', ordinal: 0, type_text: 'number' },
    });
    // METHOD_RETURN takes the METHOD's range; `return x;` is its own.
    expect(node('file:f.ts:METHOD_RETURN:f')).toMatchObject({
      type: 'METHOD_RETURN',
      data: { file: 'f.ts', range: '1:0-1:42', revision_id: revision },
    });
    expect(node('file:f.ts:RETURN:f:0')).toMatchObject({
      type: 'RETURN',
      data: { file: 'f.ts', range: '1:31-1:40', revision_id: revision },
    });
    expect(node('`f.ts`/')).toMatchObject({
      type: 'SYMBOL',
      data: { fqn: '`f.ts`/', kind: 'module', language: 'typescript' },
    });
    expect(node('`f.ts`/f().')).toMatchObject({
      type: 'SYMBOL',
      data: { fqn: '`f.ts`/f().', kind: 'function', language: 'typescript' },
    });
    expect(edges.map((e) => `${e.type} ${e.source} ${e.target}`).toSorted()).toEqual(
      [
        'HAS_ENTRY dir:. file:f.ts',
        'DEFINES file:f.ts:MODULE:$root `f.ts`/',
        'DECLARES file:f.ts:MODULE:$root file:f.ts:METHOD:f',
        'DEFINES file:f.ts:METHOD:f `f.ts`/f().',
        'HAS_PARAM file:f.ts:METHOD:f file:f.ts:PARAM:f.x',
        'SOURCE_FILE file:f.ts:MODULE:$root file:f.ts',
        'CONTAINS file:f.ts:METHOD:f file:f.ts:METHOD_RETURN:f',
        'CONTAINS file:f.ts:METHOD:f file:f.ts:RETURN:f:0',
        'CFG file:f.ts:METHOD:f file:f.ts:RETURN:f:0',
        'CFG file:f.ts:RETURN:f:0 file:f.ts:METHOD_RETURN:f',
      ].toSorted(),
    );
    expect(s.messages).toEqual([]);
  });

  // Reworked in sprint 26: a batch is its deltas, not a catch-up snapshot (decision 83).
  it('each batch: its deltas at their graph seqs, so the epoch is kept and the seq grows (I-12, I-13)', async () => {
    const root = await directory({ 'a.ts': 'a', 'gone.ts': '' });
    const s = setUp({ root });
    const watch = await s.opened();
    await writeFile(join(root, 'new.ts'), '');
    watch.batch([created('new.ts', '')]);
    await rm(join(root, 'gone.ts'));
    watch.warning('one event between takes no graph seq');
    watch.batch([deleted('gone.ts')]);
    await until(() => deltasOf(s.page()).length === 2);
    expect([stamps(s.page()), deltasOf(s.page())]).toEqual([
      ['1/0'],
      ['1/1 new.ts', '1/2 gone.ts'],
    ]);
    const report = await s.session.verify();
    expect([report?.epoch, report?.seq, s.engines.length, s.closes]).toEqual([1, 2, 1, []]);
    expect(states(report)).toBe('pass pass pass unavailable pass unavailable');
  });

  // Reworked in sprint 26: only a gap asks for a refresh after ready, so the gaps drive it.
  it('refreshes are latest-wins: one in flight, at most one queued, stamped when its read starts', async () => {
    const root = await directory({ 'a.ts': 'a' });
    const s = setUp({ root });
    const watch = await s.opened();
    const held = s.holdInspect();
    watch.gap();
    await held.reached;
    watch.gap();
    watch.gap();
    watch.gap();
    await allMicrotasks();
    expect(s.inspected).toEqual([1, 1]);
    held.open();
    await until(() => s.page().graphs.length === 3);
    await until(() => s.answered.length === 3);
    await allMicrotasks();
    expect([stamps(s.page()), s.inspected.length]).toEqual([['1/0', '1/2', '1/8'], 3]);
  });

  it('a refresh that throws is said and the watch goes on; the first graph it brings is the initial one', async () => {
    // Sprint 84 (controller ruling): a.ts became a.txt, so ready's warning is noFilesIndexed, not U6b's.
    const root = await directory({ 'a.txt': 'a' });
    const s = setUp({ root, inspectFails: (call) => call === 1 || call === 3 });
    const opening = s.session.openGraph();
    const watch = await s.watching(1);
    await watch.ready();
    await opening;
    s.page().send(READY);
    expect([s.page().graphs, s.messages]).toEqual([
      [],
      ['error: CPG: the graph refresh failed: disk on fire'],
    ]);
    // Round two (R10): no graph, so nothing to judge; the first graph is judged.
    expect([await s.session.verify(), s.timers]).toEqual([undefined, []]);
    // Sprint 26: with no graph yet, the batch's deltas fall back to a refresh (decision 83).
    watch.batch();
    await until(() => s.page().graphs.length === 1);
    expect(s.timers.map(({ ms }) => ms)).toEqual([IDLE]);
    expect((await s.session.verify())?.seq).toBe(1);
    watch.gap();
    await until(() => s.messages.length === 3);
    watch.gap();
    await until(() => s.page().graphs.length === 2);
    expect(stamps(s.page())).toEqual(['1/1', '1/5']);
    expect(s.messages).toEqual([
      'error: CPG: the graph refresh failed: disk on fire',
      `warning: CPG: ${noFilesIndexed(root)}`,
      'error: CPG: the graph refresh failed: disk on fire',
    ]);
  });

  it('closing the panel keeps the graph: verify judges it, and a new panel is sent it', async () => {
    // Sprint 84 (controller ruling): a.ts became a.txt, a FILE with no code tier.
    const root = await directory({ 'a.txt': 'a' });
    const s = setUp({ root });
    await s.opened();
    s.page().draw();
    s.page().dispose();
    expect(await s.verified()).toBe(NOT_DRAWN);
    await s.session.openGraph();
    s.page(1).send(READY);
    expect([names(s.page(1).graphs[0]), s.engines.length]).toEqual([['.', 'a.txt'], 1]);
  });
});

describe("each batch's deltas reach the panel (decision 83)", () => {
  it('a file, a folder of two files, a delete and a rename, then a rescan: in order, and the store is never read', async () => {
    // Sprint 84 (controller ruling): each .ts became a .txt, a FILE with no code tier; ready's warning is
    // noFilesIndexed (the workspace holds plain files alone), not U6b's.
    const root = await directory({ 'a.txt': 'a', 'gone.txt': 'g', 'old.txt': 'o' });
    const s = setUp({ root });
    const watch = await s.opened();
    await writeFile(join(root, 'new.txt'), 'n');
    await mkdir(join(root, 'lib'));
    await writeFile(join(root, 'lib', 'x.txt'), 'x');
    await writeFile(join(root, 'lib', 'y.py'), 'y');
    await rm(join(root, 'gone.txt'));
    await rm(join(root, 'old.txt'));
    await writeFile(join(root, 'lib', 'old.txt'), 'o');
    watch.batch([created('new.txt', 'n')]);
    watch.batch([folder('lib'), created('lib/x.txt', 'x'), created('lib/y.py', 'y')]);
    watch.batch([deleted('gone.txt')]);
    watch.batch([moved('lib/old.txt', 'old.txt', 'o')], 'rescan');
    await until(() => deltasOf(s.page()).length === 6);
    expect([stamps(s.page()), deltasOf(s.page()), s.inspected]).toEqual([
      ['1/0'],
      [
        '1/1 new.txt',
        '1/2 lib',
        '1/3 lib/x.txt',
        '1/4 lib/y.py',
        '1/5 gone.txt',
        '1/6 lib/old.txt',
      ],
      [1],
    ]);
    const held = s.page().picture();
    expect(held.payload.nodes.map((n) => n.name ?? '').toSorted()).toEqual([
      '.',
      'a.txt',
      'lib',
      'new.txt',
      'old.txt',
      'x.txt',
      'y.py',
    ]);
    s.page().draw();
    expect(await s.verified()).toBe(ALL_PASS);
    expect([s.reports.at(-1)?.seq, s.messages]).toEqual([
      6,
      [`warning: CPG: ${noFilesIndexed(root)}`],
    ]);
  });

  it("a gap: one catch-up snapshot at the batch's graph seq instead, the batch's later deltas dropped, the next batch on top", async () => {
    // Sprint 84 (controller ruling): each .ts became a .txt; ready's warning is noFilesIndexed, not U6b's.
    const root = await directory({ 'a.txt': 'a' });
    const s = setUp({ root });
    const watch = await s.opened();
    await writeFile(join(root, 'b.txt'), 'b');
    watch.gap([created('b.txt', 'b'), TOUCH]);
    await until(() => s.page().graphs.length === 2);
    await writeFile(join(root, 'c.txt'), 'c');
    watch.batch([created('c.txt', 'c')]);
    await until(() => deltasOf(s.page()).length === 1);
    expect([stamps(s.page()), deltasOf(s.page()), s.inspected.length]).toEqual([
      ['1/0', '1/3'],
      ['1/4 c.txt'],
      2,
    ]);
    expect(names(s.page().graphs[1])).toEqual(['.', 'a.txt', 'b.txt']);
    expect(s.messages).toEqual([`warning: CPG: ${noFilesIndexed(root)}`]);
  });

  // Round two (R5): the malformed delta is the batch's only one, so no later gap can stand in for it.
  it('a malformed delta (onDelta rejects): the same fallback, and nothing is said', async () => {
    // Sprint 84 (controller ruling): a.ts became a.txt; ready's warning is noFilesIndexed, not U6b's.
    const root = await directory({ 'a.txt': 'a' });
    const s = setUp({ root });
    const watch = await s.opened();
    const clash = delta('a.txt', { addedNodes: [{ id: fileId('a.txt'), type: 'DIRECTORY' }] });
    watch.batch([clash]);
    await until(() => s.page().graphs.length === 2);
    await allMicrotasks();
    expect([stamps(s.page()), deltasOf(s.page()), s.inspected.length]).toEqual([
      ['1/0', '1/1'],
      [],
      2,
    ]);
    expect(s.messages).toEqual([`warning: CPG: ${noFilesIndexed(root)}`]);
  });

  // Round two (R13): C-MODEL I-10, a delta at or below the host's seq is already applied: no fallback.
  it('a delta already applied is dropped, and asks for no snapshot', async () => {
    const root = await directory({ 'a.ts': 'a', 'b.ts': 'b', 'c.ts': 'c' });
    const s = setUp({ root });
    const watch = await s.opened();
    watch.batch([TOUCH]);
    watch.batch([TOUCH]);
    await until(() => deltasOf(s.page()).length === 2);
    watch.replay([{ ...TOUCH, seq: 1 }]);
    watch.replay([{ ...TOUCH, seq: 2 }]);
    await allMicrotasks();
    await allMicrotasks();
    expect([stamps(s.page()), deltasOf(s.page()), s.inspected.length]).toEqual([
      ['1/0'],
      ['1/1 .', '1/2 .'],
      1,
    ]);
  });

  // Round two (R6): the host still holds the replaced watch's graph, at a seq the new deltas follow.
  it("a new watch whose ready refresh failed never lays its deltas on the old watch's graph", async () => {
    // Sprint 84 (controller ruling): each .ts became a .txt, a FILE with no code tier.
    const root = await directory({ 'a.txt': 'a' });
    const s = setUp({ root, inspectFails: (call) => call === 2 });
    const first = await s.opened();
    first.fail('gone');
    await until(() => s.closes.length === 1);
    const reopening = s.session.openGraph();
    const second = await s.watching(2);
    await second.ready();
    await reopening;
    await writeFile(join(root, 'b.txt'), 'b');
    second.batch([created('b.txt', 'b')]);
    await until(() => s.page().graphs.length === 2);
    await allMicrotasks();
    expect([stamps(s.page()), deltasOf(s.page())]).toEqual([['1/0', '2/1'], []]);
    expect(names(s.page().graphs[1])).toEqual(['.', 'a.txt', 'b.txt']);
  });

  it("a batch during ready's refresh waits for it: its deltas land on the initial snapshot", async () => {
    // Sprint 84 (controller ruling): a.ts became a.txt, so its FILE delta leaves no MODULE or SYMBOL.
    const root = await directory({ 'a.txt': 'a' });
    const s = setUp({ root });
    const opening = s.session.openGraph();
    const watch = await s.watching(1);
    s.page().send(READY);
    const held = s.holdInspect();
    void watch.ready();
    await held.reached;
    // a.txt is still on disk, so the snapshot holds it; the delta after it takes it out.
    watch.batch([deleted('a.txt')]);
    await allMicrotasks();
    expect(deltasOf(s.page())).toEqual([]);
    held.open();
    await opening;
    await until(() => deltasOf(s.page()).length === 1);
    expect([stamps(s.page()), deltasOf(s.page()), s.inspected.length]).toEqual([
      ['1/0'],
      ['1/1 a.txt'],
      1,
    ]);
    expect(
      s
        .page()
        .picture()
        .payload.nodes.map((n) => n.name),
    ).toEqual(['.']);
  });
});

describe('a watch that is replaced (decision 71, BMO-121)', () => {
  // Round two (R7, R8, R9): the old refresh is still in flight when the old watch() resolves, one more is
  // queued behind it, and the configuration changes while the old watch ends.
  it('ends before the new one loads anything, and its late refresh never lands', async () => {
    // Sprint 84 (controller ruling): each .ts became a .txt, a FILE with no code tier.
    const root = await directory({ 'a.txt': 'a' });
    const s = setUp({ root, holdEnd: true });
    const first = await s.opened();
    const held = s.holdInspect();
    first.gap();
    await held.reached;
    first.gap();
    first.fail('the root went away');
    const reopening = s.session.openGraph();
    await allMicrotasks();
    expect(first.signal.aborted).toBe(true);
    await writeFile(join(root, 'b.txt'), '');
    first.end();
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 50);
    });
    // watch() has resolved, and its refresh is still in flight: nothing is closed or made yet.
    expect([s.engines.length, s.closes, s.inspected.length]).toEqual([1, [], 2]);
    await writeFile(join(root, CONFIG), 'version: 1\nwatch: { debounce_ms: 77 }\n');
    held.open();
    const second = await s.watching(2);
    expect(second.request.config).toMatchObject({ trailingMs: 77 });
    await second.ready();
    await reopening;
    // The queued refresh was dropped, and the one in flight did not land.
    expect([s.inspected, stamps(s.page())]).toEqual([
      [1, 1, 2],
      ['1/0', '2/0'],
    ]);
    expect(names(s.page().graphs[1])).toEqual(['.', 'a.txt', 'b.txt', CONFIG]);
    expect(s.log.filter((entry) => !entry.includes(': '))).toEqual([
      'connect 1',
      'watch 1',
      'graph 1/0',
      'resolved 1',
      'close 1',
      'connect 2',
      'watch 2',
      'graph 2/0',
    ]);
    expect([second.signal.aborted, s.closes]).toEqual([false, [1]]);
  });
});

describe('while a watch is live (decision 72, BMO-109)', () => {
  it('during its index, requests share it: one engine, and each resolves with its first graph', async () => {
    const root = await directory({ 'a.ts': 'a' });
    const s = setUp({ root });
    let done = 0;
    const requests = [s.session.openGraph(), s.session.openGraph(), s.session.verify()].map(
      (request) =>
        request.then(() => {
          done += 1;
        }),
    );
    await s.session.viewResolved(new FakeSurface());
    const watch = await s.watching(1);
    await allMicrotasks();
    expect([done, s.engines.length]).toEqual([0, 1]);
    await watch.ready();
    await Promise.all(requests);
    await until(() => s.reports.length === 1);
    expect([s.engines.length, s.panels.length]).toEqual([1, 1]);
    await s.session.openGraph();
    expect(s.engines).toHaveLength(1);
  });

  // Round two (review a5): a watch cpg.verify began is joined, and the panel still opens and reveals.
  it('joins a watch cpg.verify began, and still shows the panel', async () => {
    // Sprint 84 (controller ruling): a.ts became a.txt, a FILE with no code tier.
    const root = await directory({ 'a.txt': 'a' });
    const s = setUp({ root });
    const requests = [s.session.verify(), s.session.openGraph(), s.session.openGraph()];
    const watch = await s.watching(1);
    await until(() => s.panels.length >= 1);
    s.page().send(READY);
    await watch.ready();
    await Promise.all(requests);
    await until(() => s.reports.length === 1);
    expect([s.engines.length, s.panels.length, s.page().revealed]).toEqual([1, 1, 1]);
    expect(names(s.page().graphs[0])).toEqual(['.', 'a.txt']);
  });

  it('after its first graph: only shows the panel, and an edit since comes with the watch', async () => {
    const root = await directory({ 'a.ts': 'a' });
    const s = setUp({ root });
    const watch = await s.opened();
    await writeFile(join(root, 'b.ts'), '');
    await s.session.openGraph();
    expect([s.engines.length, s.page().revealed, s.page().graphs.length]).toEqual([1, 1, 1]);
    watch.batch([created('b.ts', '')]);
    await until(() => deltasOf(s.page()).length === 1);
    expect([stamps(s.page()), deltasOf(s.page())]).toEqual([['1/0'], ['1/1 b.ts']]);
  });

  // P109 (controller decision 202a): a view VS Code resolves on its own takes a live watch's graph at once.
  // Merged with sprint 84 (controller ruling): the restored-panel test this replaced used a.txt, a FILE
  // with no code tier, and checked the first graph's names; both are kept here.
  it('a view VS Code resolves while it indexes (cpg.verify began it) is given its page at once, and its first graph', async () => {
    const root = await directory({ 'a.txt': 'a' });
    const s = setUp({ root });
    const verifying = s.session.verify();
    const watch = await s.watching(1);
    const view = new FakeSurface();
    await s.session.viewResolved(view);
    expect([view.idled, view.html === '']).toEqual([0, false]);
    view.send(READY);
    expect(view.posted.map(({ type }) => type)).toEqual(['theme']);
    await watch.ready();
    await verifying;
    await until(() => view.graphs.length === 1);
    expect([stamps(view), s.engines.length, s.panels.length]).toEqual([['1/0'], 1, 0]);
    expect(names(view.graphs[0])).toEqual(['.', 'a.txt']);
    await s.session.openGraph();
    expect([view.revealed, s.engines.length, s.panels.length]).toEqual([1, 1, 0]);
  });

  it('a view disposed and resolved again while it is live (the view moved) is sent the graph held', async () => {
    const root = await directory({ 'a.ts': 'a' });
    const s = setUp({ root });
    await s.opened();
    s.page().dispose();
    const resolved = new FakeSurface();
    await s.session.viewResolved(resolved);
    resolved.send(READY);
    expect([resolved.idled, stamps(resolved), s.engines.length, s.panels.length]).toEqual([
      0,
      ['1/0'],
      1,
      1,
    ]);
  });

  it('cpg.verify with no graph: starts the watch, opens no panel, waits for its first graph, then judges', async () => {
    const root = await directory({ 'a.ts': 'a' });
    const s = setUp({ root });
    let answer: unknown = 'waiting';
    const asked = s.session.verify().then((report) => {
      answer = report;
    });
    const watch = await s.watching(1);
    await allMicrotasks();
    expect([answer, s.listed]).toEqual(['waiting', []]);
    await watch.ready();
    await asked;
    expect(states(s.reports[0])).toBe(NOT_DRAWN);
    expect([answer, s.panels.length, s.engines.length]).toEqual([s.reports[0], 0, 1]);
    expect(pending(s.timers)).toEqual([]);
    await s.session.verify();
    expect(s.engines).toHaveLength(1);
  });

  it("cpg.verify with no graph, or the watch's end when it stops first: undefined, until there is one", async () => {
    const root = await directory({ 'a.ts': 'a' });
    const s = setUp({ root });
    const asked = s.session.verify();
    (await s.watching(1)).fail('disk on fire');
    expect(await asked).toBeUndefined();
    expect([s.messages, s.reports]).toEqual([['error: CPG: the watch stopped: disk on fire'], []]);
    const again = s.session.verify();
    await (await s.watching(2)).ready();
    expect(states(await again)).toBe(NOT_DRAWN);
    expect(await setUp({ root: undefined }).session.verify()).toBeUndefined();
  });
});

describe('a verify run that finishes after a newer graph landed (decision 73, BMO-85)', () => {
  it('is shown nowhere, and cpg.verify resolves with the next run, at once, which is posted (I-19, I-22)', async () => {
    const root = await directory({ 'a.ts': 'a' });
    const s = setUp({ root });
    const watch = await s.opened();
    s.page().draw();
    await s.scheduledRun();
    const held = s.holdListing();
    let answer: unknown = 'waiting';
    const asked = s.session.verify().then((report) => {
      answer = report;
    });
    await held.reached;
    await writeFile(join(root, 'b.ts'), 'b');
    watch.batch([created('b.ts', 'b')]);
    await until(() => deltasOf(s.page()).length === 1);
    const reads = s.read.length;
    held.open();
    await until(() => s.read.length > reads);
    await allMicrotasks();
    expect([answer, s.reports.length, s.page().verifications.length]).toEqual(['waiting', 1, 1]);
    // R10: the next run is owed to cpg.verify, so it starts at once and judges the change too.
    await asked;
    expect(pending(s.timers)).toEqual([]);
    const fresh = s.reports[1];
    expect([answer, fresh?.epoch, fresh?.seq, s.reports.length]).toEqual([fresh, 1, 1, 2]);
    // The page drew seq 0, so its report lags the graph judged (I-19).
    expect(states(fresh)).toBe('pass pass pass stale pass unavailable');
    expect(s.page().verifications.map(stamp)).toEqual(['1/0', '1/1']);
  });

  it("after a new epoch too: a run on the stopped watch's graph is dropped once the new one's lands", async () => {
    const root = await directory({ 'a.ts': 'a' });
    const s = setUp({ root });
    const first = await s.opened();
    first.fail('gone');
    await until(() => s.closes.length === 1);
    const held = s.holdListing();
    let answer: unknown = 'waiting';
    const asked = s.session.verify().then((report) => {
      answer = report;
    });
    await held.reached;
    const reopening = s.session.openGraph();
    await (await s.watching(2)).ready();
    await reopening;
    const reads = s.read.length;
    held.open();
    await until(() => s.read.length > reads);
    await allMicrotasks();
    // Both graphs are at seq 0: only the epoch says that the run is stale.
    expect([answer, s.reports, s.page().verifications]).toEqual(['waiting', [], []]);
    await asked;
    expect(pending(s.timers)).toEqual([]);
    expect([answer, s.reports[0]?.epoch, s.reports[0]?.seq]).toEqual([s.reports[0], 2, 0]);
  });
});

describe('what the watch says (decision 74)', () => {
  it('a warning event: CPG: <message>, as a warning, and the watch goes on', async () => {
    const root = await directory({ 'a.ts': 'a' });
    const s = setUp({ root });
    const watch = await s.opened([]);
    watch.warning('cannot watch sub: EACCES');
    watch.batch();
    await until(() => deltasOf(s.page()).length === 1);
    expect(s.messages).toEqual(['warning: CPG: cannot watch sub: EACCES']);
  });

  it('an error event: said; the graph and what judges it stay; the next openGraph starts a new watch', async () => {
    // Sprint 84 (controller ruling): a.ts became a.txt; with b.py indexed, ready warns nothing, so the
    // error is the only message (it was the one after U6b's warning).
    const root = await directory({ 'a.txt': 'a', 'b.py': 'b' });
    const s = setUp({ root });
    const watch = await s.opened();
    watch.fail('disk on fire');
    await until(() => s.closes.length === 1);
    // Loop 15 decision 696 (ty by default): indexing b.py looks for ty, which this test's engine does not, and
    // says so before the error.
    expect(s.messages).toEqual([TY_UNAVAILABLE, 'error: CPG: the watch stopped: disk on fire']);
    expect(s.page().graphs).toHaveLength(1);
    expect(await s.verified()).toBe(NOT_DRAWN);
    const reopening = s.session.openGraph();
    await (await s.watching(2)).ready();
    await reopening;
    expect(stamps(s.page())).toEqual(['1/0', '2/0']);
  });

  it('a bad configuration, after a watch stopped: names the file, keeps the graph and what judges it', async () => {
    // Sprint 84 (controller ruling): a.ts became a.txt; ready's warning (message 0) is noFilesIndexed.
    const root = await directory({ 'a.txt': 'a' });
    const s = setUp({ root });
    (await s.opened()).fail('gone');
    await writeFile(join(root, CONFIG), 'version: 1\nincludes: [x]\n');
    await s.session.openGraph();
    expect(s.messages).toHaveLength(3);
    expect(s.messages[2]).toMatch(
      /^error: CPG: cannot read the configuration: .*cpg\.config\.yaml.*includes/,
    );
    expect([s.engines.length, s.page().graphs.length]).toEqual([1, 1]);
    // The graph is judged as it was indexed: the new config file is an extra file on disk.
    expect(await s.verified()).toMatch(/^fail /);
    await rm(join(root, CONFIG));
    expect(await s.verified()).toMatch(/^pass /);
    const reopening = s.session.openGraph();
    await (await s.watching(2)).ready();
    await reopening;
    expect(s.page().graphs).toHaveLength(2);
  });

  // Round two (review a6): a narrower scope, so a run that clears the graph, or what judges it, shows.
  it('a refused store, after a watch stopped: said, and the graph is still judged as it was indexed', async () => {
    // Sprint 84 (controller ruling): a.ts became a.txt; with b.py indexed, ready warns nothing, so the
    // store's error follows the stop alone (it followed U6b's warning and the stop).
    const root = await directory({ 'a.txt': 'a', 'b.py': 'b' });
    const s = setUp({ root });
    (await s.opened()).fail('gone');
    await writeFile(
      join(root, CONFIG),
      'version: 1\ninclude: ["nothing.ts"]\nconsumers: { store: falkor }\nstore: { falkor: { max_rows_per_file: 900 } }\n',
    );
    await s.session.openGraph();
    // slice(2): ty's warning (loop 15 decision 696, ty by default) and the stop.
    expect(s.messages.slice(2)).toEqual([
      'error: CPG: cannot open the graph store: cannot open FalkorDB at 127.0.0.1:6382/cpg: no FalkorDB in this test',
    ]);
    expect([s.closes, s.page().graphs.length]).toEqual([[1], 1]);
    // The store settings reach the engine only when the switch is falkor (defaults: remote, 30000).
    expect(s.engines.map((config) => config.store)).toEqual([
      undefined,
      { mode: 'remote', queryTimeoutMs: 30_000, maxRowsPerFile: 900 },
    ]);
    await rm(join(root, CONFIG));
    expect(await s.verified()).toBe(NOT_DRAWN);
  });

  // Post-implementation (sabotage #12): a watch that stops while it is still the latest.
  it('a watch that stops on an error: its refresh in flight lands, the one queued behind it is dropped', async () => {
    const root = await directory({ 'a.ts': 'a' });
    const s = setUp({ root });
    const watch = await s.opened();
    const held = s.holdInspect();
    watch.gap();
    await held.reached;
    watch.gap();
    watch.fail('gone');
    held.open();
    await until(() => s.closes.length === 1);
    await allMicrotasks();
    expect([s.inspected.length, stamps(s.page())]).toEqual([2, ['1/0', '1/2']]);
  });

  it('a session that will not close: said once the watch has ended', async () => {
    const root = await directory({ 'a.ts': 'a' });
    const s = setUp({ root, closeFails: true });
    const watch = await s.opened([]);
    expect(s.messages).toEqual([]);
    watch.fail('gone');
    await until(() => s.messages.length === 2);
    expect(s.messages).toEqual([
      'error: CPG: the watch stopped: gone',
      'error: CPG: cannot close the graph store: stuck',
    ]);
  });

  // Round two (R12).
  it('a watch() that rejects: said as the watch stopping; its session closes, and the next one starts', async () => {
    const root = await directory({ 'a.ts': 'a' });
    const s = setUp({
      root,
      engine: (n) => (n === 1 ? { watch: () => Promise.reject(new Error('broken')) } : {}),
    });
    await s.session.openGraph();
    expect([s.messages, s.closes]).toEqual([['error: CPG: the watch stopped: broken'], [1]]);
    const reopening = s.session.openGraph();
    await (await s.watching(1)).ready([]);
    await reopening;
    expect([s.engines.length, stamps(s.page())]).toEqual([2, []]);
    s.page().send(READY);
    expect(stamps(s.page())).toEqual(['1/0']);
  });

  // Round two (R12).
  it('a session that will not close after dispose: nothing is said', async () => {
    const root = await directory({ 'a.ts': 'a' });
    const s = setUp({ root, closeFails: true });
    await s.opened([]);
    s.session.dispose();
    await until(() => s.closes.length === 1);
    await allMicrotasks();
    expect(s.messages).toEqual([]);
  });

  it("shows the warnings: the configuration's, then ready's, zero files included", async () => {
    const root = await directory({
      'a.txt': '',
      [CONFIG]: 'version: 1\ninclude: [/nowhere/*]\nlanguages: { python: true }\n',
    });
    const s = setUp({ root });
    await s.opened();
    expect(s.messages).toEqual([
      `warning: CPG: ${join(root, CONFIG)}: 'languages' is parsed but not applied (ResolvedConfig has no languages key); no files indexed under ${root}`,
    ]);
  });

  // Round two (review a7): the real index always warns, so this one drops its warnings.
  it('with nothing to warn about: says nothing', async () => {
    const root = await directory({ 'a.ts': 'a' });
    const s = setUp({ root });
    await s.opened([]);
    expect(s.messages).toEqual([]);
  });

  it('no folder: a message, no panel and no engine', async () => {
    const s = setUp({ root: undefined });
    await s.session.openGraph();
    await s.session.verify();
    expect(s.messages).toEqual([
      'error: CPG: open a folder first',
      'error: CPG: open a folder first',
    ]);
    expect([s.panels.length, s.engines.length, s.reports.length]).toEqual([0, 0, 0]);
  });
});

// Sprint 25 (the drift crawl): controller decision 78 (the watch's interval comes from the configuration)
// and 79 (cpg.rescan fires the live watch's trigger, or says there is none).
const NONE = 'warning: CPG: no graph is being watched';

// Controller decision 264 (sprint 89b): the per-save cascade budget comes from the configuration.
describe('the cascade budget (decision 264)', () => {
  it.each([
    ['the default', undefined, 1000],
    ["the file's", 'version: 1\nwatch: { cascade_budget_ms: 0 }\n', 0],
  ] as const)('the watch asks for %s cascade budget', async (_what, file, ms) => {
    const root = await directory(file === undefined ? {} : { [CONFIG]: file });
    const s = setUp({ root });
    void s.session.openGraph();
    const watch = await s.watching(1);
    expect(watch.request.config.cascadeBudgetMs).toBe(ms);
  });
});

describe('cpg.rescan (decisions 78, 79)', () => {
  it.each([
    ['the default', undefined, 300000],
    ["the file's", 'version: 1\nwatch: { rescan_interval_ms: 0 }\n', 0],
  ] as const)('the watch asks for %s rescan interval', async (_what, file, ms) => {
    const root = await directory(file === undefined ? {} : { [CONFIG]: file });
    const s = setUp({ root });
    void s.session.openGraph();
    const watch = await s.watching(1);
    expect(watch.request.config.rescanIntervalMs).toBe(ms);
  });

  it('during a live watch it reaches every listener the watch subscribed, and says nothing', async () => {
    const root = await directory({ 'a.ts': 'a' });
    const s = setUp({ root });
    const watch = await s.opened();
    const said = [...s.messages];
    const heard: string[] = [];
    const offFirst = watch.request.rescan?.subscribe(() => heard.push('first'));
    watch.request.rescan?.subscribe(() => heard.push('second'));
    s.session.rescan();
    offFirst?.();
    s.session.rescan();
    expect([heard, s.messages]).toEqual([['first', 'second', 'second'], said]);
  });

  it('with no live watch it only says so: before any, once the watch has closed, with no folder', async () => {
    const root = await directory({ 'a.ts': 'a' });
    const s = setUp({ root });
    s.session.rescan();
    const watch = await s.opened();
    const heard: string[] = [];
    watch.request.rescan?.subscribe(() => heard.push('closed'));
    watch.fail('gone');
    await until(() => watch.ended);
    s.session.rescan();
    const none = setUp({ root: undefined });
    none.session.rescan();
    expect(heard).toEqual([]);
    expect(s.messages.filter((m) => m === NONE)).toHaveLength(2);
    expect(none.messages).toEqual([NONE]);
  });

  it('reaches only the watch now live, never one it replaced; after dispose it does nothing and says nothing', async () => {
    const root = await directory({ 'a.ts': 'a' });
    const s = setUp({ root });
    const first = await s.opened();
    const heard: string[] = [];
    first.request.rescan?.subscribe(() => heard.push('first'));
    first.fail('stopped');
    await until(() => first.ended);
    void s.session.openGraph();
    const second = await s.watching(2);
    second.request.rescan?.subscribe(() => heard.push('second'));
    s.session.rescan();
    s.session.dispose();
    const said = s.messages.length;
    s.session.rescan();
    // Round two (R8): and once the watch has ended, with none live.
    await until(() => second.ended);
    await allMicrotasks();
    s.session.rescan();
    expect([heard, s.messages.length]).toEqual([['second'], said]);
  });
});

describe('cpg.verify', () => {
  it('judges the graph held: one stale revision fails revision-reconciliation alone (E4), until its batch', async () => {
    // Sprint 84 (controller ruling): a.ts became a.txt, a FILE with no code tier, so the scripted FILE
    // delta leaves no MODULE at the old revision.
    const root = await directory({ 'a.txt': 'a', 'b.py': 'b' });
    const s = setUp({ root });
    const watch = await s.opened();
    s.page().draw();
    expect(await s.verified()).toBe(ALL_PASS);
    // Same length, same names: only the bytes differ.
    await writeFile(join(root, 'a.txt'), 'A');
    expect(await s.verified()).toBe('pass pass pass pass fail unavailable');
    expect(s.reports.at(-1)?.checks[4]?.localisedTo).toEqual(['a.txt']);
    // At once, in place of the debounced run.
    expect(pending(s.timers)).toEqual([]);
    expect(s.page().verifications).toHaveLength(2);
    watch.batch([changed('a.txt', 'A')]);
    await until(() => deltasOf(s.page()).length === 1);
    s.page().draw();
    expect(await s.verified()).toBe(ALL_PASS);
    expect(s.engines).toHaveLength(1);
  });

  it('judges by the scope its watch started with, until the next watch', async () => {
    const root = await directory({ 'a.ts': 'a', 'b.py': 'b', [CONFIG]: 'version: 1\n' });
    const s = setUp({ root });
    const first = await s.opened();
    await writeFile(join(root, CONFIG), 'version: 1\ninclude: ["*.ts"]\n');
    expect(await s.verified()).toMatch(/^pass .* fail unavailable$/);
    first.fail('gone');
    const reopening = s.session.openGraph();
    await (await s.watching(2)).ready();
    await reopening;
    expect(await s.verified()).toBe(NOT_DRAWN);
  });

  it('runs IDLE after the graph lands and after the page draws, and reaches the page', async () => {
    const root = await directory({ 'a.ts': 'a' });
    const s = setUp({ root });
    await s.opened();
    expect(await s.scheduledRun()).toEqual([IDLE]);
    expect(states(s.reports[0])).toBe(NOT_DRAWN);
    s.page().draw();
    expect(await s.scheduledRun()).toEqual([IDLE]);
    expect(states(s.reports[1])).toBe(ALL_PASS);
    expect(s.page().posted.map(({ type }) => type)).toEqual([
      'theme',
      'graph',
      'verification',
      'communities',
      'verification',
    ]);
    s.page().draw({ renderedNodeCount: 1 });
    await s.scheduledRun();
    expect(states(s.reports[2])).toBe('pass pass pass fail pass unavailable');
  });

  it('is not asked for before there is a graph, whatever the page reports', async () => {
    const root = await directory({ 'a.ts': 'a' });
    const s = setUp({ root });
    const opening = s.session.openGraph();
    const watch = await s.watching(1);
    s.page().send(READY);
    const report = { payloadNodeCount: 0, renderedNodeCount: 0, renderedEdgeCount: 0 };
    s.page().send({
      type: 'render-report',
      epoch: 0,
      seq: -1,
      report: { ...report, duplicateEdges: 0, droppedNodeIds: [], frameMs: 1 },
    });
    expect(s.timers).toEqual([]);
    await watch.ready();
    await opening;
    expect(s.timers.map(({ ms }) => ms)).toEqual([IDLE]);
  });

  // R10 (bet 2 of the 2026-12-13 performance research).
  it('pauses while the view is hidden or the window unfocused; the change owed runs once both are so again', async () => {
    const root = await directory({ 'a.ts': 'a' });
    const s = setUp({ root });
    const watch = await s.opened();
    expect(pending(s.timers).map(({ ms }) => ms)).toEqual([IDLE]);
    s.session.setViewVisible(false);
    expect(pending(s.timers)).toEqual([]);
    watch.batch();
    await until(() => deltasOf(s.page()).length === 1);
    s.session.setWindowFocused(false);
    s.session.setViewVisible(true);
    expect([pending(s.timers), s.reports]).toEqual([[], []]);
    s.session.setWindowFocused(true);
    expect(await s.scheduledRun()).toEqual([IDLE]);
    expect(s.reports.map(({ seq }) => seq)).toEqual([1]);
    expect(pending(s.timers)).toEqual([]);
  });

  it('takes the view and the window as they start: hidden, the first graph asks for no run until shown', async () => {
    const root = await directory({ 'a.ts': 'a' });
    const s = setUp({ root, viewVisible: false });
    await s.opened();
    expect(pending(s.timers)).toEqual([]);
    s.session.setViewVisible(true);
    expect(pending(s.timers).map(({ ms }) => ms)).toEqual([IDLE]);
    const u = setUp({ root, focused: false });
    await u.opened();
    expect(pending(u.timers)).toEqual([]);
    u.session.setWindowFocused(true);
    expect(pending(u.timers).map(({ ms }) => ms)).toEqual([IDLE]);
  });

  it('cpg.verify judges at once while paused, every file read', async () => {
    const root = await directory({ 'a.ts': 'a', 'b.txt': 'b' });
    const s = setUp({ root, focused: false, viewVisible: false });
    await s.opened();
    s.page().draw();
    await writeFile(join(root, 'b.txt'), 'B');
    expect(await s.verified()).toBe('pass pass pass pass fail unavailable');
    expect(s.read.toSorted()).toEqual(['a.ts', 'b.txt']);
    expect(pending(s.timers)).toEqual([]);
  });

  it('logs each pause and resume once (debug)', async () => {
    const root = await directory({ 'a.ts': 'a' });
    const { log, lines } = recorder();
    const s = setUp({ root, log });
    s.session.setViewVisible(false);
    await s.opened();
    s.session.setViewVisible(true);
    s.session.setViewVisible(true);
    s.session.setWindowFocused(false);
    s.session.setViewVisible(false);
    s.session.setWindowFocused(true);
    s.session.setViewVisible(true);
    s.session.setViewVisible(false);
    s.session.dispose();
    s.session.setViewVisible(true);
    s.session.setWindowFocused(false);
    expect(lines.filter((line) => line.includes('automatic verify'))).toEqual([
      'debug automatic verify resumed',
      'debug automatic verify paused (the window is unfocused)',
      'debug automatic verify resumed',
      'debug automatic verify paused (the graph view is hidden)',
    ]);
  });

  it('says so when a run or its report fails, and the next one still runs', async () => {
    // Sprint 84 (controller ruling): a.ts became a.txt; ready's warning (message 0) is noFilesIndexed.
    const root = await directory({ 'a.txt': 'a' });
    let broken = true;
    const s = setUp({
      root,
      onReport: () => {
        if (broken) throw new Error('no status bar');
      },
    });
    await s.opened();
    await s.verified();
    expect(s.messages.slice(1)).toEqual(['error: CPG: verify failed: no status bar']);
    broken = false;
    await s.verified();
    expect([s.messages.length, s.reports.length]).toEqual([2, 2]);
  });
});

// Controller decision 40 (U3.1.2): what a host test reads.
describe('what cpg.verify resolves with', () => {
  it('the report the editor is shown, of the run it caused', async () => {
    const root = await directory({ 'a.ts': 'a', 'b.py': 'b' });
    const s = setUp({ root });
    await s.opened();
    s.page().draw();
    const fine = await s.session.verify();
    expect(states(fine)).toBe(ALL_PASS);
    await writeFile(join(root, 'a.ts'), 'A');
    const stale = await s.session.verify();
    expect(states(stale)).toBe('pass pass pass pass fail unavailable');
    expect([stale?.epoch, stale?.seq]).toEqual([1, 0]);
    expect([s.reports.length, s.reports[0], s.reports[1]]).toEqual([2, fine, stale]);
  });

  it("with no graph: the first graph's", async () => {
    const root = await directory({ 'a.ts': 'a' });
    const s = setUp({ root });
    const asked = Promise.all([s.session.verify(), s.session.verify()]);
    await (await s.watching(1)).ready();
    expect((await asked).map(states)).toEqual([NOT_DRAWN, NOT_DRAWN]);
    expect(s.engines).toHaveLength(1);
  });

  it('undefined once deactivated, and the run going then', async () => {
    const root = await directory({ 'a.ts': 'a' });
    const s = setUp({ root });
    const asked = s.session.verify();
    await (await s.watching(1)).ready();
    expect(states(await asked)).toBe(NOT_DRAWN);
    const going = s.session.verify();
    s.session.dispose();
    expect([await going, await s.session.verify()]).toEqual([undefined, undefined]);
    expect(s.reports).toHaveLength(1);
  });
});

// U6d.2b (BMO-145 acceptance 3; controller decision 162): `cpg analyze`'s rules in the verify run that is
// shown. Expected values: decision 162, graph-session.ts's doc comment, and the rules' doc comments for
// the two findings planted (import-cycle and size exist on master; no assertion reads another rule).
// L5a (U11.6.1 part 1): every rule off now names the three flow rules too (their file keys are
// `analyze.rules.<id>.enabled`, as unresolved-import's), so none runs and the result is empty.
const PLANTED = {
  'p.py': 'import q\n',
  'q.py': 'import p\n\n\ndef wide(a, b, c, d, e, f, g, h):\n    return a\n',
};
const CYCLE_FINDING = 'import-cycle warning p.py import cycle: p.py -> q.py -> p.py';
const SIZE_FINDING = 'size info q.py long parameter list: wide has 8 parameters (more than 7)';
/** The planted findings of a result, as `<rule> <severity> <file> <message>`. */
const planted = (result: AnalyzeResult | undefined): string[] =>
  (result?.findings ?? [])
    .filter(({ ruleId }) => ruleId === 'import-cycle' || ruleId === 'size')
    .map(({ ruleId, severity, file, message }) => `${ruleId} ${severity} ${file} ${message}`);
const EVERY_RULE_OFF = [
  'version: 1',
  'analyze:',
  '  rules:',
  '    import-cycle: { enabled: false }',
  '    hub: { enabled: false }',
  '    unresolved-import: { enabled: false }',
  '    size: { enabled: false }',
  '    unreachable-code: { enabled: false }',
  '    constant-condition: { enabled: false }',
  '    always-raises: { enabled: false }',
  // G1a (BMO-215): centrality is on by default too (decision 355d Q6).
  '    centrality: { enabled: false }',
  // G1b (BMO-216): and community (decision 355f).
  '    community: { enabled: false }',
  // ND-17 (U7): and the dependency rules.
  '    undeclared-dependency: { enabled: false }',
  '    unused-dependency: { enabled: false }',
  // BMO-226 (U-b): and duplicate-definition.
  '    duplicate-definition: { enabled: false }',
  // Loop 13 decision 625: and unused-function.
  '    unused-function: { enabled: false }',
  // Loop 14 decision 647: and complexity.
  '    complexity: { enabled: false }',
  // Loop 14 decision 651: and cd-depth.
  '    cd-depth: { enabled: false }',
  '',
].join('\n');

describe('analyze, in the verify run that is shown (U6d.2b, decision 162)', () => {
  it('once per graph, after the first one and after each batch: the rules on the graph verify judged', async () => {
    const root = await directory(PLANTED);
    const given: { readonly payload: GraphPayload; readonly config: AnalyzeConfig }[] = [];
    const { log, lines } = recorder();
    const s = setUp({
      root,
      log,
      analyze: (payload, config) => {
        given.push({ payload, config });
        return analyze(payload, config);
      },
    });
    const watch = await s.opened();
    expect(s.analyses).toEqual([]);
    await s.scheduledRun();
    expect(planted(s.analyses[0])).toEqual([CYCLE_FINDING, SIZE_FINDING]);
    // No configuration file: the defaults. The graph is the one held, which the page was sent.
    expect(given.map(({ config }) => config)).toStrictEqual([ANALYZE_DEFAULTS]);
    expect(given[0]?.payload).toEqual(s.page().picture().payload);
    expect(s.analyses[0]).toStrictEqual(analyze(s.page().picture().payload, ANALYZE_DEFAULTS));
    // Round two (review 2c): the log line counts what this run found.
    const found = String(s.analyses[0]?.findings.length);
    const said = lines.filter((line) => line.startsWith('info analyze '));
    expect(said.map((line) => line.replace(/ in \d+\.\d ms$/, ''))).toEqual([
      `info analyze at seq 0: ${found} findings`,
    ]);
    // A render-report and cpg.verify judge the same graph again: no second analysis.
    s.page().draw();
    await s.scheduledRun();
    await s.verified();
    expect([s.reports.length, s.analyses.length]).toEqual([3, 1]);
    // Round two (review 1a): the configuration is the watch's, not what the disk says now.
    await writeFile(join(root, CONFIG), EVERY_RULE_OFF);
    watch.batch();
    await until(() => deltasOf(s.page()).length === 1);
    // Verify's debounce: nothing until its run.
    expect(s.analyses).toHaveLength(1);
    await s.scheduledRun();
    expect(given.map(({ payload }) => payload.seq)).toEqual([0, 1]);
    expect(given.map(({ config }) => config)).toStrictEqual([ANALYZE_DEFAULTS, ANALYZE_DEFAULTS]);
    expect(planted(s.analyses[1])).toEqual([CYCLE_FINDING, SIZE_FINDING]);
  });

  it('with the configuration of the watch whose first graph began the epoch, though the seq is the same', async () => {
    const cycleOff = 'version: 1\nanalyze: { rules: { import-cycle: { enabled: false } } }\n';
    const root = await directory({ ...PLANTED, [CONFIG]: cycleOff });
    const s = setUp({ root });
    const first = await s.opened();
    await s.scheduledRun();
    expect(planted(s.analyses[0])).toEqual([SIZE_FINDING]);
    await writeFile(
      join(root, CONFIG),
      'version: 1\nanalyze: { rules: { size: { max_params: 8 } } }\n',
    );
    first.fail('gone');
    const reopening = s.session.openGraph();
    await (await s.watching(2)).ready();
    await reopening;
    await s.scheduledRun();
    expect(s.reports.map(({ epoch, seq }) => `${String(epoch)}/${String(seq)}`)).toEqual([
      '1/0',
      '2/0',
    ]);
    expect(planted(s.analyses[1])).toEqual([CYCLE_FINDING]);
  });

  it('a run whose graph moved while it ran analyses nothing; the run after it analyses its own graph', async () => {
    const root = await directory(PLANTED);
    const seqs: number[] = [];
    const s = setUp({
      root,
      analyze: (payload, config) => {
        seqs.push(payload.seq);
        return analyze(payload, config);
      },
    });
    const watch = await s.opened();
    await s.scheduledRun();
    const held = s.holdListing();
    const asked = s.session.verify();
    await held.reached;
    watch.batch();
    await until(() => deltasOf(s.page()).length === 1);
    const reads = s.read.length;
    held.open();
    await until(() => s.read.length > reads);
    await allMicrotasks();
    expect([s.reports.length, seqs]).toEqual([1, [0]]);
    await asked;
    expect([s.reports.length, seqs, s.analyses.length]).toEqual([2, [0, 1], 2]);
  });

  it('every rule off in cpg.config.yaml: no findings, and nothing fails (decision 162g)', async () => {
    const root = await directory({ ...PLANTED, [CONFIG]: EVERY_RULE_OFF });
    const { log, lines } = recorder();
    const s = setUp({ root, log });
    await s.opened();
    await s.scheduledRun();
    expect(s.analyses).toStrictEqual([{ findings: [], skipped: {} }]);
    expect(lines.filter((line) => line.startsWith('error'))).toEqual([]);
  });

  it('what analyze throws is logged with its cause, not shown; onAnalysis is given undefined; the verdict still shows', async () => {
    const root = await directory(PLANTED);
    let broken = true;
    // Round two (review 1b): the channel is given the very Error thrown, so it prints its stack.
    const fire = new Error('rule on fire');
    const { log, lines } = recorder();
    const { errors, log: keeping } = keepingErrors(log);
    const s = setUp({
      root,
      log: keeping,
      analyze: (payload, config) => {
        if (broken) throw fire;
        return analyze(payload, config);
      },
    });
    const watch = await s.opened();
    await s.scheduledRun();
    expect([s.analyses, s.reports.length]).toEqual([[undefined], 1]);
    expect(lines).toContain('error CPG: analyze failed: rule on fire | rule on fire');
    expect(errors).toEqual([['CPG: analyze failed: rule on fire', fire]]);
    expect(errors[0]?.[1]).toBe(fire);
    expect(s.messages.filter((text) => text.includes('analyze'))).toEqual([]);
    broken = false;
    watch.batch();
    await until(() => deltasOf(s.page()).length === 1);
    await s.scheduledRun();
    expect(planted(s.analyses[1])).toEqual([CYCLE_FINDING, SIZE_FINDING]);
    // Round two (review 2a): a failure after a result clears it too.
    broken = true;
    watch.batch();
    await until(() => deltasOf(s.page()).length === 2);
    await s.scheduledRun();
    expect([s.analyses.length, s.analyses[2], s.reports.length]).toEqual([3, undefined, 3]);
  });

  it('what onAnalysis throws with a result: the same, and it is then given undefined', async () => {
    const root = await directory(PLANTED);
    const refused = new Error('no problems panel');
    const { log, lines } = recorder();
    const { errors, log: keeping } = keepingErrors(log);
    const s = setUp({
      root,
      log: keeping,
      onAnalysis: (result) => {
        if (result !== undefined) throw refused;
      },
    });
    await s.opened();
    await s.scheduledRun();
    expect(s.analyses.map((result) => planted(result))).toEqual([
      [CYCLE_FINDING, SIZE_FINDING],
      [],
    ]);
    expect(s.analyses[1]).toBeUndefined();
    expect(lines).toContain('error CPG: analyze failed: no problems panel | no problems panel');
    expect(errors.map(([, cause]) => cause === refused)).toEqual([true]);
    expect([s.reports.length, s.messages.filter((text) => text.includes('failed'))]).toEqual([
      1,
      [],
    ]);
  });
});

describe('analyze when onReport throws (round two, review 2b)', () => {
  it('the graph is analysed at the next run that is shown', async () => {
    const root = await directory(PLANTED);
    let broken = true;
    const s = setUp({
      root,
      onReport: () => {
        if (broken) throw new Error('no status bar');
      },
    });
    await s.opened();
    await s.scheduledRun();
    expect([s.reports.length, s.analyses]).toEqual([1, []]);
    broken = false;
    await s.verified();
    expect([s.reports.length, s.analyses.length]).toEqual([2, 1]);
    expect(planted(s.analyses[0])).toEqual([CYCLE_FINDING, SIZE_FINDING]);
  });
});

describe('the page', () => {
  it('opens source through the opener, and shows what went wrong', async () => {
    // Sprint 84 (controller ruling): a.ts became a.txt; with b.py indexed, ready warns nothing, so the
    // three reveal messages are all there is (they followed U6b's warning: 4 messages, now 3).
    const root = await directory({ 'a.txt': 'a', 'b.py': '' });
    const asked: unknown[] = [];
    const opener: SourceOpener = {
      open: (request) => {
        asked.push(request);
        return request.filePath === 'b.py' ? Promise.reject(new Error('busy')) : Promise.resolve();
      },
    };
    const s = setUp({ root, opener });
    await s.opened();
    for (const id of ['file:a.txt', 'file:b.py', 'dir:.', 'file:nope']) {
      s.page().send({ type: 'reveal', nodeId: id });
    }
    // Loop 15 decision 696 (ty by default): indexing b.py also says that ty was not looked for.
    await until(() => s.messages.length === 4);
    expect(asked).toEqual([{ filePath: 'a.txt' }, { filePath: 'b.py' }]);
    expect(s.messages.toSorted()).toEqual([
      'warning: CPG: cannot open b.py: busy',
      'warning: CPG: dir:. has no source location to open',
      'warning: CPG: the graph has no node file:nope',
      TY_UNAVAILABLE,
    ]);
  });

  it('is sent a theme change alone', async () => {
    const root = await directory({ 'a.ts': 'a' });
    const s = setUp({ root });
    await s.opened();
    const light: ThemeSnapshot = { ...THEME, kind: 'light' };
    s.session.setTheme(light);
    expect(s.page().posted.slice(2)).toEqual([
      { type: 'theme', protocol: 1, epoch: 1, theme: light },
    ]);
  });
});

describe('deactivation (decision 74)', () => {
  it('aborts the watch at once, says nothing after, cancels the pending verify, and leaves the panel open', async () => {
    // Sprint 84 (controller ruling): a.ts became a.txt; ready's warning is noFilesIndexed, not U6b's.
    const root = await directory({ 'a.txt': 'a' });
    const s = setUp({ root, holdEnd: true });
    const watch = await s.opened();
    s.session.dispose();
    expect(watch.signal.aborted).toBe(true);
    expect(s.timers.every((timer) => timer.cancelled)).toBe(true);
    expect(s.page().disposed).toBe(0);
    watch.warning('late');
    watch.batch();
    watch.fail('later');
    // Round two (m1): a refresh the batch may start (it should not) has settled before anything is read.
    await until(() => s.answered.length === s.inspected.length);
    await allMicrotasks();
    expect([s.messages, s.closes, stamps(s.page())]).toEqual([
      [`warning: CPG: ${noFilesIndexed(root)}`],
      [],
      ['1/0'],
    ]);
    watch.end();
    await until(() => s.closes.length === 1);
    const before = s.page().posted.length;
    s.session.setTheme(THEME);
    expect(s.page().posted).toHaveLength(before);
    await s.session.verify();
    await allMicrotasks();
    expect([s.listed, s.messages.length]).toEqual([[], 1]);
  });

  // Post-implementation (sabotage #25): dispose lands before the engine has closed the watch.
  it('a refresh queued behind the one in flight is never started after dispose', async () => {
    const root = await directory({ 'a.ts': 'a' });
    const s = setUp({ root, holdEnd: true });
    const watch = await s.opened();
    const held = s.holdInspect();
    watch.gap();
    await held.reached;
    watch.gap();
    s.session.dispose();
    held.open();
    await until(() => s.answered.length === 2);
    await allMicrotasks();
    expect([s.inspected.length, s.closes]).toEqual([2, []]);
    watch.end();
    await until(() => s.closes.length === 1);
  });

  it.each(['before ready', "with ready's refresh in flight"] as const)(
    '%s: delivers and says nothing, and the session closes',
    async (when) => {
      const root = await directory({ 'a.ts': 'a' });
      const s = setUp({ root });
      const opening = s.session.openGraph();
      const watch = await s.watching(1);
      s.page().send(READY);
      const held = s.holdInspect();
      if (when !== 'before ready') {
        void watch.ready();
        await held.reached;
        // Round two (R9): one more queued behind it, dropped.
        watch.batch();
      }
      s.session.dispose();
      // Round two (R7): the session is not closed while a refresh is in flight.
      await allMicrotasks();
      expect(s.closes).toEqual(when === 'before ready' ? [1] : []);
      held.open();
      await opening;
      await until(() => s.closes.length === 1);
      await allMicrotasks();
      expect([s.messages, s.page().graphs, watch.signal.aborted]).toEqual([[], [], true]);
      expect(s.inspected).toHaveLength(when === 'before ready' ? 0 : 1);
      await s.session.verify();
      expect([s.engines.length, s.messages]).toEqual([1, []]);
    },
  );

  // P109 (controller decision 202a): the graph held is not taken by a view once deactivated, though the
  // aborted watch has not closed yet.
  it('a view VS Code resolves after deactivation is idle: nothing starts, nothing is said', async () => {
    const root = await directory({ 'a.ts': 'a' });
    const s = setUp({ root, holdEnd: true });
    await s.opened([]);
    s.session.dispose();
    const view = new FakeSurface();
    await s.session.viewResolved(view);
    await allMicrotasks();
    expect([view.idled, view.html, s.engines.length, s.messages]).toEqual([1, '', 1, []]);
  });
});

describe('on the real engine and @parcel/watcher', () => {
  // Round two (R6): the waits below are 10 s each, so the test's own limit is above both.
  it(
    'a file written joins the graph and a deleted one leaves it, in one epoch; dispose closes it',
    { timeout: 30_000 },
    async () => {
      // Sprint 84 (controller ruling): each .ts became a .txt, a FILE with no code tier.
      const root = await directory({ 'a.txt': 'a' });
      const s = setUp({ root, real: true });
      await s.session.openGraph();
      s.page().send(READY);
      expect(names(s.page().graphs[0])).toEqual(['.', 'a.txt']);
      // Sprint 26: the page is sent one graph, then each batch's deltas (decision 83).
      const held = (): string[] =>
        s
          .page()
          .picture()
          .payload.nodes.map((n) => n.name ?? '')
          .toSorted();
      await writeFile(join(root, 'b.txt'), 'b');
      await until(() => held().includes('b.txt'), 10_000);
      await rm(join(root, 'a.txt'));
      await until(() => !held().includes('a.txt'), 10_000);
      expect([held(), s.page().graphs.length]).toEqual([['.', 'b.txt'], 1]);
      const sent = s.page().posted.filter((m) => m.type === 'graph' || m.type === 'graph-delta');
      const seen = sent.map((m) => stamp(m).split('/').map(Number));
      expect([...new Set(seen.map(([epoch]) => epoch))]).toEqual([1]);
      expect(seen[0]).toEqual([1, 0]);
      const seqs = seen.map(([, seq]) => seq ?? -1);
      expect(seqs).toEqual(seqs.map((_, at) => at));
      s.session.dispose();
      await until(() => s.closes.length === 1);
    },
  );
});

/** Round two (review 1b): `log`, with the arguments of each error call kept as they were given. */
function keepingErrors(log: Logger) {
  const errors: unknown[][] = [];
  const keeping: Logger = {
    ...log,
    error: (message, ...args) => {
      errors.push([message, ...args]);
      log.error(message, ...args);
    },
  };
  return { errors, log: keeping };
}

/** A Logger that records `<level> <message>`, and the stack of an Error argument. */
const recorder = () => {
  const lines: string[] = [];
  const at =
    (level: string) =>
    (message: string | Error, ...args: unknown[]): void => {
      const extra = args.find((arg): arg is Error => arg instanceof Error);
      lines.push(`${level} ${String(message)}${extra === undefined ? '' : ` | ${extra.message}`}`);
    };
  const log: Logger = {
    trace: at('trace'),
    debug: at('debug'),
    info: at('info'),
    warn: at('warn'),
    error: at('error'),
  };
  return { log, lines };
};

describe('the log', () => {
  it('says what the session does, and logs each message it shows', async () => {
    const root = await directory({ 'a.ts': 'a' });
    const { log, lines } = recorder();
    const s = setUp({ root, log });
    await s.opened(['one warning']);
    expect(lines).toContain('info cpg.openGraph');
    expect(lines).toContain(`info watch 1: starting in ${root}`);
    expect(lines).toContain('warn CPG: one warning');
    expect(s.messages).toContain('warning: CPG: one warning');
  });

  it('logs a protocol fault from the page as a warning', async () => {
    const root = await directory({ 'a.ts': 'a' });
    const { log, lines } = recorder();
    const s = setUp({ root, log });
    await s.opened();
    s.page().send('not a message');
    expect(lines).toContain('warn protocol fault: unknown-message');
  });

  it('logs an error it shows with the cause', async () => {
    const { log, lines } = recorder();
    const s = setUp({ log });
    await s.session.openGraph();
    expect(lines).toContain('error CPG: open a folder first');
  });
});

// P109 (controller decision 202a): a graph view VS Code resolves on its own (the CPG container shown, a reload,
// the view moved) starts nothing; only cpg.openGraph and cpg.verify start a watch. Expected values: decision
// 202a and 202c, viewResolved's and openGraph's doc comments, and decision 72.
describe('a graph view VS Code resolves on its own (decision 202a)', () => {
  it('with no live watch: idle, and nothing starts: no watch, no engine, no panel, nothing said', async () => {
    const root = await directory({ 'a.ts': 'a' });
    const s = setUp({ root });
    const view = new FakeSurface();
    await s.session.viewResolved(view);
    // A session that begins a watch now makes its engine: time enough for this one to have made one.
    const control = setUp({ root });
    void control.session.openGraph();
    await until(() => control.engines.length === 1);
    expect([view.idled, view.html, view.revealed, s.engines.length, s.panels.length]).toEqual([
      1,
      '',
      0,
      0,
      0,
    ]);
    expect([s.watched.length, s.messages]).toEqual([0, []]);
    s.session.rescan();
    expect(s.messages).toEqual(['warning: CPG: no graph is being watched']);
  });

  it('with no folder: idle, and nothing is said', async () => {
    const s = setUp({ root: undefined });
    const view = new FakeSurface();
    await s.session.viewResolved(view);
    await allMicrotasks();
    expect([view.idled, view.html, s.engines.length, s.messages]).toEqual([1, '', 0, []]);
  });

  it('after the watch stopped: idle; cpg.openGraph then starts a new watch', async () => {
    const root = await directory({ 'a.ts': 'a' });
    const s = setUp({ root });
    const first = await s.opened([]);
    first.fail('gone');
    await until(() => s.closes.length === 1);
    s.page().dispose();
    const view = new FakeSurface();
    await s.session.viewResolved(view);
    expect([view.idled, view.html, s.engines.length]).toEqual([1, '', 1]);
    const opening = s.session.openGraph();
    await (await s.watching(2)).ready([]);
    await opening;
    expect(s.engines).toHaveLength(2);
  });

  it('says which it is in the log: idle, or the live graph', async () => {
    const root = await directory({ 'a.ts': 'a' });
    const { log, lines } = recorder();
    const s = setUp({ root, log });
    await s.session.viewResolved(new FakeSurface());
    const verifying = s.session.verify();
    await (await s.watching(1)).ready([]);
    await verifying;
    await s.session.viewResolved(new FakeSurface());
    expect(lines.filter((line) => line.includes('graph view'))).toEqual([
      'info the graph view is idle until CPG: Open Graph',
      'info the graph view takes the live graph',
    ]);
  });
});

// P109 (controller decision 202b): the view's show can reject (VS Code never resolved it within the bound).
// Expected values: openGraph's doc comment and the session's ("no public method rejects").
describe('cpg.openGraph when the graph view does not come (decision 202b)', () => {
  const LOST = 'VS Code did not resolve the cpg.graph view within 15000 ms';
  const SAID = `CPG: cannot show the graph view: ${LOST}`;

  it('is said as an error with its cause, never rejected; the watch goes on, and the next one shows the graph', async () => {
    const root = await directory({ 'a.ts': 'a' });
    const { log, lines } = recorder();
    const s = setUp({
      root,
      log,
      panelFails: (call) => (call === 1 ? Promise.reject(new Error(LOST)) : undefined),
    });
    const opening = s.session.openGraph();
    const watch = await s.watching(1);
    // Round two (review 1d): the failed show does not end openGraph before the watch's first graph.
    expect(await settledYet(opening)).toBe(false);
    await watch.ready([]);
    await expect(opening).resolves.toBeUndefined();
    expect([s.messages, s.panels.length]).toEqual([[`error: ${SAID}`], 0]);
    expect(lines).toContain(`error ${SAID} | ${LOST}`);
    await s.session.openGraph();
    s.page().send(READY);
    expect([s.engines.length, s.panels.length, stamps(s.page()), s.messages.length]).toEqual([
      1,
      1,
      ['1/0'],
      1,
    ]);
  });

  // Round two (review 1e): openGraph waits for its show too, not only for the watch's first graph.
  it('resolves once the show has failed, though the first graph came before', async () => {
    const root = await directory({ 'a.ts': 'a' });
    const held = gate();
    const s = setUp({
      root,
      panelFails: () =>
        held.opened.then(() => {
          throw new Error(LOST);
        }),
    });
    const opening = s.session.openGraph();
    await (await s.watching(1)).ready([]);
    // cpg.verify resolves with a report only once the first graph has landed.
    expect(await s.session.verify()).toBeDefined();
    expect([await settledYet(opening), s.messages]).toEqual([false, []]);
    held.open();
    await expect(opening).resolves.toBeUndefined();
    expect(s.messages).toEqual([`error: ${SAID}`]);
  });

  it('after deactivation: nothing is said', async () => {
    const root = await directory({ 'a.ts': 'a' });
    const s = setUp({ root, panelFails: () => Promise.reject(new Error(LOST)) });
    const opening = s.session.openGraph();
    s.session.dispose();
    await expect(opening).resolves.toBeUndefined();
    await allMicrotasks();
    expect(s.messages).toEqual([]);
  });
});
