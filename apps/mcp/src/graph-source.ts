// The server's one view of the graph (U10.1.1, C-MCP attach; ND-1): it attaches the store its config
// names through CpgEngine alone, keeps it fresh, and reports its state. It never exits the process:
// every failure is the `error` state, and the tools say so.

import type {
  AnalyzeConfig,
  AskGit,
  CpgConfigInput,
  CpgEngine,
  EngineConfig,
  EngineSession,
  QueryResult,
  WatchEvent,
} from '@cpg/engine';
import { errorMessage } from '@cpg/model';
import type { GraphPayload } from '@cpg/model';
import { loadConfig } from './config';

/** C-MCP GraphState: `error` is final. */
export type GraphState = 'starting' | 'indexing' | 'ready' | 'error';

export interface SourceStatus {
  readonly state: GraphState;
  /** The workspace root, absolute. */
  readonly root: string;
  /** consumers.store once the config resolved, else null. */
  readonly store: 'memory' | 'falkor' | null;
  /** The engine's identity once built, else null. */
  readonly engine: CpgEngine['identity'] | null;
  /** The config file read, else null. */
  readonly configFile: string | null;
  /** The config's warnings. */
  readonly warnings: readonly string[];
  /** Graph changes seen: +1 on ready, +1 per watch batch (memory). Falkor stays at 1. */
  readonly generation: number;
  /** now() when generation last rose, else null. */
  readonly updatedAt: number | null;
  /** Why the state is `error`, else null. */
  readonly error: string | null;
  /**
   * How many files hold no answers of a type checker, as the watch last said (C-WATCH INV-36); absent when it
   * said none, and with falkor, where no watch runs here. REAL.
   */
  readonly filesWithoutChecker?: number;
}

export interface GraphSource {
  status(): SourceStatus;
  /**
   * The graph the store holds (`engine.inspect`), or null while no session is open. Memory: one
   * read per generation, shared; falkor: a fresh read per call. A failed read rejects with the
   * engine's error, changes no state, and is not kept.
   */
  read(): Promise<GraphPayload | null>;
  /**
   * One read-only Cypher query (sprint 90j, query_cypher): `engine.read(session, cypher, timeoutMs,
   * params)` on the session the source holds, its QueryResult as the engine gives it, or null while
   * no session is open (before attach, after an error, after close). `params` is handed on as given,
   * undefined included. It does not look at the store: query_cypher refuses the memory store before
   * calling it. A rejection is the engine's error, unchanged; nothing is cached and no state changes.
   */
  query(
    cypher: string,
    timeoutMs: number,
    params: Readonly<Record<string, unknown>> | undefined,
  ): Promise<QueryResult | null>;
  /**
   * The analyze settings of the config attach loaded (sprint 93c, controller decision 304): the
   * `analyze` of the same resolved workspace config the store and the watch use (loadConfig: the
   * root, the config file, the defaults), so graph_status's findings are `cpg analyze`'s for that
   * config. Null until loadConfig resolves, and when it failed; once loaded it stays the same object
   * for the life of the source, through an error state and after close. It reads nothing.
   */
  analyzeConfig(): AnalyzeConfig | null;
  /** AttachOptions.trackedIgnored: graph_status's findings read files as `cpg analyze` does. */
  readonly askGit?: AskGit | undefined;
  /** Aborts the watch, then closes the session; idempotent. Never rejects: a failed close is logged. */
  close(): Promise<void>;
}

export interface AttachOptions {
  /** Absolute. */
  readonly workspace: string;
  /** Absolute, or undefined to discover one. */
  readonly configFile: string | undefined;
  /** EngineConfig.version: the server's manifest version. */
  readonly version: string;
  readonly createEngine: (config: EngineConfig) => CpgEngine;
  /** How to ask git which ignored files it tracks, as `createEngine`'s engine asks. */
  readonly trackedIgnored?: AskGit;
  /** One stderr line, without its newline. */
  readonly log: (line: string) => void;
  readonly now: () => number;
}

type LiveStatus = { -readonly [K in keyof SourceStatus]: SourceStatus[K] };

interface OpenSession {
  readonly engine: CpgEngine;
  readonly session: EngineSession;
  readonly config: CpgConfigInput;
}

/** The EngineConfig the CLI's engineConfigOf builds, with only the store consumer left on. */
function engineConfig(version: string, config: CpgConfigInput): EngineConfig {
  return {
    version,
    consumers: { inspect: false, vscode: false, store: config.consumers.store },
    tiers: config.tiers,
    ...(config.consumers.store === 'falkor'
      ? { store: { mode: config.store.mode, queryTimeoutMs: config.queryTimeoutMs } }
      : {}),
  };
}

/**
 * Starts the C-MCP attach steps and returns at once: loadConfig; createEngine with only the store
 * consumer on; memory: a write session and `engine.watch` (`indexing`, then `ready`); falkor: a
 * read-only session, then `ready`. A failure at any step, a watch `error` event (its error's
 * message), or a `closed` event close() did not cause (`the watch closed: <reason>`), is `error`,
 * and an open session is then closed. A failure's message is the error's (an EngineError's
 * already carries its remedy), or String() of a non-Error. A session that opens after close() is
 * closed at once, nothing more starts, and a step that fails after close() is not reported (the
 * state stays as it was). Each state change logs one line naming the state (and
 * the error); each config warning, each of the first index's and each
 * watch `warning` event logs one line holding its text.
 */
// REAL
export function attachGraph(opts: AttachOptions): GraphSource {
  const current: LiveStatus = {
    state: 'starting',
    root: opts.workspace,
    store: null,
    engine: null,
    configFile: null,
    warnings: [],
    generation: 0,
    updatedAt: null,
    error: null,
  };
  let closing = false;
  let sessionClosed = false;
  /** Set once connect resolves, including when close() already won the race. */
  let session: EngineSession | undefined;
  /** Set only when a session is kept: read() is null until then, and after close. */
  let open: OpenSession | undefined;
  let watchAbort: AbortController | undefined;
  let watchDone: Promise<void> = Promise.resolve();
  let closePromise: Promise<void> | undefined;
  let analyzeLoaded: AnalyzeConfig | null = null;
  let cache: { readonly generation: number; readonly promise: Promise<GraphPayload> } | undefined;

  function status(): SourceStatus {
    return { ...current };
  }

  async function closeSession(): Promise<void> {
    if (sessionClosed) return;
    const loose = session;
    if (loose === undefined) return;
    sessionClosed = true;
    session = undefined;
    open = undefined;
    try {
      await loose.close();
    } catch (error: unknown) {
      opts.log(`closing the session failed: ${errorMessage(error)}`);
    }
  }

  function enterError(message: string): void {
    if (current.state === 'error') return;
    current.state = 'error';
    current.error = message;
    opts.log(`error: ${message}`);
    watchAbort?.abort();
    void closeSession();
  }

  /** What the watch says of the files without a checker's answers; it says nothing with no checker on. */
  function noteUnanswered(count: number | undefined): void {
    if (count === undefined) delete current.filesWithoutChecker;
    else current.filesWithoutChecker = count;
  }

  function onEvent(event: WatchEvent): void {
    if (closing || current.state === 'error') return;
    if (event.kind === 'ready' || event.kind === 'batch') noteUnanswered(event.filesWithoutChecker);
    if (event.kind === 'ready') {
      current.generation += 1;
      current.updatedAt = opts.now();
      current.state = 'ready';
      for (const warning of event.report.warnings) opts.log(warning);
      opts.log('ready');
      return;
    }
    if (event.kind === 'batch') {
      current.generation += 1;
      current.updatedAt = opts.now();
      return;
    }
    if (event.kind === 'warning') {
      opts.log(event.message);
      return;
    }
    if (event.kind === 'error') {
      enterError(event.error.message);
      return;
    }
    enterError(`the watch closed: ${event.reason}`);
  }

  async function read(): Promise<GraphPayload | null> {
    const held = open;
    if (held === undefined) return null;
    if (current.store === 'falkor') return held.engine.inspect(held.session, held.config);
    const generation = current.generation;
    if (cache !== undefined && cache.generation === generation) return cache.promise;
    // Shared, not copied: the tools only read it, and it is held for one generation.
    const promise =
      held.engine.inspectShared?.(held.session, held.config) ??
      held.engine.inspect(held.session, held.config);
    cache = { generation, promise };
    try {
      return await promise;
    } catch (error: unknown) {
      if (cache !== undefined && cache.promise === promise) cache = undefined;
      throw error;
    }
  }

  async function run(): Promise<void> {
    try {
      const loaded = await loadConfig(opts.workspace, opts.configFile);
      analyzeLoaded = loaded.config.analyze;
      if (closing) return;
      current.store = loaded.config.consumers.store;
      current.configFile = loaded.file;
      current.warnings = loaded.warnings;
      for (const warning of loaded.warnings) opts.log(warning);

      const built = opts.createEngine(engineConfig(opts.version, loaded.config));
      current.engine = built.identity;
      if (closing) return;

      const opened = await built.connect(
        {
          host: loaded.config.store.host,
          port: loaded.config.store.port,
          graph: loaded.config.store.graph,
        },
        { readOnly: loaded.config.consumers.store === 'falkor' },
      );
      session = opened;
      if (closing) return;
      open = { engine: built, session: opened, config: loaded.config };

      if (loaded.config.consumers.store === 'memory') {
        current.state = 'indexing';
        opts.log('indexing');
        watchAbort = new AbortController();
        watchDone = built.watch(
          {
            config: {
              ...loaded.config,
              trailingMs: loaded.config.watch.trailingMs,
              ceilingMs: loaded.config.watch.ceilingMs,
              rescanIntervalMs: loaded.config.watch.rescanIntervalMs,
              cascadeBudgetMs: loaded.config.watch.cascadeBudgetMs,
            },
            session: opened,
          },
          onEvent,
          watchAbort.signal,
        );
        return;
      }

      current.generation = 1;
      current.updatedAt = opts.now();
      current.state = 'ready';
      opts.log('ready');
    } catch (error: unknown) {
      if (closing) return;
      enterError(errorMessage(error));
    }
  }

  // REAL
  function analyzeConfig(): AnalyzeConfig | null {
    return analyzeLoaded;
  }

  // REAL
  async function query(
    cypher: string,
    timeoutMs: number,
    params: Readonly<Record<string, unknown>> | undefined,
  ): Promise<QueryResult | null> {
    const held = open;
    if (held === undefined) return null;
    return held.engine.read(held.session, cypher, timeoutMs, params);
  }

  const started = run();

  async function finish(): Promise<void> {
    closing = true;
    watchAbort?.abort();
    await watchDone;
    await started;
    await closeSession();
  }

  function close(): Promise<void> {
    closePromise ??= finish();
    return closePromise;
  }

  return { status, read, query, analyzeConfig, askGit: opts.trackedIgnored, close };
}
