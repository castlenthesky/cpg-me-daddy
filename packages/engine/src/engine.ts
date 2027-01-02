// createEngine: the engine's one constructor. Only a front door (apps/*) calls it (03-architecture §2
// rule 3, check-deps rule engine-call-site); this package defines it and never calls it.

import { realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { detectDocker, ping } from '@cpg/falkordb-service';
import { createExtractor, type Extractor } from '@cpg/extract';
import { CPG_SCHEMA, type GraphPayload, type SchemaDocInput, type WorkspacePath } from '@cpg/model';
import {
  BUILTIN_LANGUAGES,
  createLanguageRegistry,
  createParseService,
  type ParseService,
  type ParseServiceOptions,
} from '@cpg/parse';
import {
  NullResolver,
  PythonPathResolver,
  TsPathResolver,
  type ProcessHost,
  type Resolver,
} from '@cpg/resolve';
import {
  CHECKER_PER_FILE_MS,
  CHECKER_PER_SITE_MS,
  createTsChecker,
  createTy,
  hostDoesNotLookForTy,
  hostDoesNotLookForTypescript,
  nodeProcessHost,
  type CheckerLinkOptions,
  type CheckerLocation,
  type TyAsk,
  type TyLinkOptions,
  type WarmResolver,
} from './checker';
import {
  createPythonValidator,
  validateFiles,
  type LocatePython,
  type PythonValidator,
} from './python-validity';
import { createMemoryStore, type GraphSink, type MemoryStore } from '@cpg/sink';
import {
  openCpgStore,
  type OpenedCpgStore,
  type GraphStore,
  type WriteOp,
  type WriteReceipt,
} from '@cpg/store';
import { createParcelWatchBackend, type TimerApi, type WatchBackend } from '@cpg/watch';
import { createCodeTier } from './code-tier';
import { createExtractBuild } from './build-stamp';
import { runDoctor, type DoctorProbes } from './doctor';
import { createFalkorSink } from './falkor-sink';
import {
  DEFAULT_STORE_SETTINGS,
  EngineError,
  falkorConfigOf,
  readQuery,
  readWhole,
  type FalkorRead,
  storeFailure,
  unavailable,
  writeWhole,
  type EngineStoreSettings,
  type OpenFalkor,
} from './falkor-session';
import { atReadRevisions, readConfiguration } from './index-run/configuration';
import { startIndex, type IndexContext, type IndexDeps, type TsPass } from './index-run/context';
import { judgeFiles } from './index-run/judge';
import { refuseOversized } from './index-run/rows';
import { finishedRun, interruptedRun } from './index-run/report';
import { resolveFiles } from './index-run/resolve';
import { finishWalk, walkFiles } from './index-run/walk';
import { writeGraph, type IndexStages } from './index-run/write';
import type {
  ConsumerSwitches,
  CpgEngine,
  DoctorConfig,
  DoctorEnv,
  DoctorReport,
  EngineSession,
  IndexConfig,
  IndexProgress,
  IndexReport,
  IndexRequest,
  QueryResult,
  StoreTarget,
  VerifyConfig,
  VerifyReport,
  WatchEvent,
  WatchRequest,
} from './port';
import { packageScopeOf } from './package-imports';
import { outsideOfTy } from './ty-inputs';
import { runResolvePass, type ResolvePassOutcome, type ResolverOptions } from './resolve-pass';
import { PassWorkspace } from './resolve-stages/workspace';
import { createRowLimit } from './row-limit';
import { verifyStore, type CheckerRecord, type ResolveRecord, type VerifySource } from './verify';
import { runWatch, type IndexRun } from './watch';
import { trackedIgnored, type AskGit } from './walker/tracked';

export interface EngineConfig {
  /** identity.version: the front door's manifest version, never a literal (C-CLI I-13). */
  readonly version: string;
  /** The resolved switches: the engine builds only the sinks they enable (owner decision 5). */
  readonly consumers: ConsumerSwitches;
  /**
   * The store settings beside the target (CpgConfigInput's store.mode, store.maxRowsPerFile and
   * queryTimeoutMs), read only when consumers.store is 'falkor'. Absent: DEFAULT_STORE_SETTINGS.
   */
  readonly store?: EngineStoreSettings;
  /**
   * Accepted and unread (sprint 82, controller decision 199c): grammars are compiled into the native
   * addon (BMO-154 unit 2), and `cpg doctor` checks the addon in `runtimeDir`, not a grammar
   * directory. The VS Code extension still passes it.
   */
  readonly grammarDir?: string;
  /**
   * The folder holding the native addon, absolute (stop-list 192; C-PARSE Q1; BMO-154 unit 2): the
   * code tier's ParseServiceOptions.runtimeDir. The VS Code extension gives the folder of its
   * install that `bun run compile` copies it into. Absent: the package anchor beside `@cpg/parse`.
   * A folder without it is a warning (`runtime-unavailable`), never fatal.
   */
  readonly runtimeDir?: string;
  /**
   * The one tier set this engine extracts with and records (controller decision 256): CpgConfigInput's
   * `tiers`, which every front door passes. Absent: the statement tier on. The code tier hands it to
   * the extractor (CodeTierOptions.tiers); a FalkorDB write session's bootstrap records it in
   * META_DATA.tiers as the optional tiers on (['cfg'] or []), so a graph built with another set is
   * dropped and rebuilt, never mixed. A read session never bootstraps and is opened as before.
   */
  readonly tiers?: { readonly cfg: boolean };
}

/** A durable store sink: MemoryStore, or FalkorStore composed with its sink half (createFalkorSink). */
export type EngineSink = GraphSink & GraphStore;

/**
 * The chain links the resolve pass builds when `EngineDeps.createResolvers` is absent, fresh on
 * every call, given the pass's options: `[new PythonPathResolver(options), new
 * TsPathResolver(options), new NullResolver()]` (C-RESOLVE default_chains v1_python_cli, plus ts-path
 * by controller decision 205, reading `tsProject` by decision 214). Exported so a caller that wraps
 * the links (the resolver harness, U6c.3a) wraps the ones that ship.
 */
export function defaultResolvers(options: ResolverOptions): readonly Resolver[] {
  return [new PythonPathResolver(options), new TsPathResolver(options), new NullResolver()];
}

export interface EngineDeps {
  /** Host-adapter sinks (e.g. the VS Code panel's, U3), written after the built-in ones. */
  readonly sinks?: readonly EngineSink[];
  /**
   * The instance to use as the built-in memory store; a test plants graphs in it. A MemoryStore,
   * because inspect reads it whole (`readAll`).
   */
  readonly memoryStore?: MemoryStore;
  /**
   * The resolve pass's chain links, in chain order, built afresh for each pass (index, and each
   * watch batch that writes the code tier), given the pass's options: `sourceRoots` from config
   * (decision 131) and `tsProject`, the TypeScript project configuration read from the walk's
   * tsconfig*.json and package.json files (`buildTsProject`; sprint 87, decision 214 (a)), held and
   * rebuilt by the watch. Default: `defaultResolvers(options)`, `[new PythonPathResolver(options),
   * new TsPathResolver(options), new NullResolver()]` (C-RESOLVE default_chains v1_python_cli).
   */
  readonly createResolvers?: (options: ResolverOptions) => readonly Resolver[];
  /**
   * The host the checkers are spawned through (sprint 91a, decision 301). Default:
   * `nodeProcessHost()`.
   */
  readonly processHost?: ProcessHost;
  /**
   * Loop 15 decision 677: where ty is, asked once per index pass while resolve.python.checker is fill
   * and the pass extracted a Python file. The hosts pass one `tyFinder` over their environment, which
   * downloads the pinned release when there is none (sprint 15D); the pass waits for it. A found one's
   * `note` is a warning of the index, its `how` is resolution-health's. It must not reject. Default:
   * unavailable, `this host does not look for ty`.
   */
  readonly locateTy?: (ask: TyAsk) => CheckerLocation | Promise<CheckerLocation>;
  /** Builds the ty link for one index pass. Default: `createTy` (TyResolver on `[command, 'server']`). */
  readonly createTy?: (options: TyLinkOptions) => Resolver;
  /**
   * Loop 15 decision 770: what ty reads outside the workspace at `root`; ty is not asked when that changes while
   * it starts. The engine reads no environment: the hosts pass `outsideOfTy` over their own. Default:
   * `outsideOfTy` over none, so the user's ty.toml and the packages of an active environment are not looked at.
   */
  readonly outsideOfTy?: (root: string) => Promise<readonly string[]>;
  /**
   * U9.1.3 (controller decision 542): where the TypeScript checker's `typescript` is for the
   * workspace at `root`, asked once per index pass while resolve.typescript.checker is fill. The
   * engine reads no environment: the CLI passes `locateTypescript` over its own. Default:
   * unavailable, `this host does not look for typescript`.
   */
  readonly locateTypescript?: (root: string) => CheckerLocation;
  /**
   * Builds the TypeScript checker link for one index pass. Default: `createTsChecker`. A link with
   * `warm` is warmed on the root before the walk (decision 544), and closed however the run ends.
   */
  readonly createTsChecker?: (options: CheckerLinkOptions) => WarmResolver;
  /**
   * BMO-191 (PV1a; owner decision 348, controller decisions 348a and 348d): where each CPython
   * release's interpreter is. The engine reads no environment: every host that builds an engine (the
   * CLI, cpg-mcp, the VS Code engine worker) passes `locateCpython` over its own. Absent: Python
   * validity is `off` (IndexReport.python.validity), and no file is judged.
   *
   * Present, an index judges its Python files (python-validity.ts) after the walk (the walk's
   * pyproject.toml files give the targets) and before the resolve pass and the writes:
   * - one validator per index, `createPythonValidator({ locate: locatePython, host: processHost,
   *   cwd: os.tmpdir(), timers })`, disposed when the judging ends;
   * - `validateFiles(validator, buildPythonTargets(the walk's pyproject texts,
   *   config.pythonRequiresPython), ...)` over every extracted file the walk gave language `python`,
   *   in walk order, each with the bytes the walk read for it;
   * - each judged file replaces its extraction everywhere after that (the resolve pass, the writes,
   *   the held files a watch starts from, IndexedFile.syntaxError), so FILE.syntax_error is its CPython
   *   text (C-STORE INV-26 sets, clears and compares it);
   * - `python.validity` is the judging's report; its warnings follow the code tier's warnings;
   * - `python.newerSyntax` and `python.floorUnknown` read the extraction's own syntaxError, as before.
   * An interrupted index judges nothing: `{ state: 'on', releases: [] }`.
   *
   * A watch judges each batch's extracted Python files the same way, with the targets of the index it
   * started with (IndexRun.pythonTargets) and one validator for its whole life, disposed when it ends;
   * the batch's warnings carry the judging's warnings. A pyproject.toml created, changed, moved or
   * deleted during a watch does not change those targets (PV1b): the batch warns `<path> changed: the
   * watch judges Python files against the ranges read when it started, until the next index`.
   */
  readonly locatePython?: LocatePython;
  /**
   * Loop 14 decision 670: which ignored files git tracks, asked once by each index (and so at the start
   * of a watch) and each verify. The engine reads no environment: every host that builds an engine passes
   * `trackedIgnored` over its own. Default: `trackedIgnored` with none, so git inherits this process's.
   */
  readonly trackedIgnored?: AskGit;
  /**
   * The backend `watch` subscribes with. Default: @parcel/watcher (`createParcelWatchBackend`), on
   * `now`, with node's `realpath` so macOS real paths map back onto the root.
   */
  readonly watchBackend?: WatchBackend;
  /**
   * The clock `watch` stamps with: WatchEvent `at`, the session's `clock.settledAt`, the end of a
   * write, and the default backend's `observedAt` (C-CLI I-30). Default `Date.now`, looked up at
   * each call.
   */
  readonly now?: () => number;
  /** The watch session's timers (debounce, retry backoff). Default: the global ones. */
  readonly timers?: TimerApi;
  /**
   * The code tier's extractor; its `grammars` are the languages the code tier runs for (decision
   * 96). Default: `createExtractor()` from @cpg/extract.
   */
  readonly extractor?: Extractor;
  /**
   * Builds the engine's one ParseService, on the first file the code tier parses (decision 100).
   * Default: @cpg/parse's `createParseService`.
   */
  readonly createParseService?: (options: ParseServiceOptions) => ParseService;
  /**
   * Opens FalkorDB when consumers.store is 'falkor' (connect), and for cpg doctor's graph checks.
   * Default: @cpg/store's `openCpgStore`. A test substitutes a fake so nothing dials a port.
   */
  readonly openFalkor?: OpenFalkor;
  /** Composes an opened FalkorStore into the sink writeAll writes. Default: `createFalkorSink`. */
  readonly falkorSink?: (opened: OpenedCpgStore) => EngineSink;
  /** cpg doctor's probes; each absent one is the real probe. */
  readonly doctorProbes?: Partial<DoctorProbes>;
  /**
   * BMO-186 (decisions 347a, 347b; C-STORE INV-30): the extraction build every replace-file carries.
   * `index` (and so the start of `watch`) asks it once per run, after the code tier ran and before
   * the run's first write, when the run has a covered file (none: it is never asked). A rejection
   * rejects the run before anything is written: an EngineError as it is, anything else as an
   * EngineError, kind `engine-rejected`, message `extraction build: <its message>`. After the
   * start, the watch asks it right before each replace-file it writes (WatchDeps.extractBuild), and
   * `verify` asks it when the graph holds a FILE the code tier wrote. Default: build-stamp's
   * `createExtractBuild(() => codeTier.grammarLines())`.
   */
  readonly extractBuild?: () => Promise<string>;
}

/** What one connect() opened beyond the built-in sinks. */
interface FalkorSession {
  readonly opened: OpenedCpgStore;
  readonly target: StoreTarget;
  /** Present for a write session only: the sink writeAll writes after memory. */
  readonly sink: EngineSink | undefined;
}

/**
 * U9.1.3 (decision 542): the TypeScript checker's warm-up cap. LanguageServer.ready() returns at the
 * server's load end, so the cap costs only what a load takes; it is large because the server answers
 * nothing while it builds its projects' programs, and a site asked before that times out.
 */
const TS_WARMUP_MS = 60_000;
/** The files the TypeScript checker reads (TsCheckerResolver.reads). */
const TS_CHECKED = /\.(?:ts|tsx|mts|cts)$/;
const TS_DECLARATION = /\.d\.(?:ts|mts|cts)$/;

export function createEngine(config: EngineConfig, deps: EngineDeps = {}): CpgEngine {
  // REAL
  const memory: MemoryStore = deps.memoryStore ?? createMemoryStore({ id: 'memory' });
  const hostSinks: readonly EngineSink[] = deps.sinks ?? [];
  const sinks: readonly EngineSink[] = [memory, ...hostSinks];
  const storeSettings = config.store ?? DEFAULT_STORE_SETTINGS;
  const openFalkor: OpenFalkor = deps.openFalkor ?? openCpgStore;
  const tierCfg = config.tiers?.cfg ?? true;
  const composeFalkorSink =
    deps.falkorSink ?? ((opened: OpenedCpgStore): EngineSink => createFalkorSink(opened.store));
  const falkorSessions = new WeakMap<EngineSession, FalkorSession>();
  /** The open write session's FalkorDB sink: one at a time per engine. */
  let falkorWrite: FalkorSession | undefined;
  const readNow = (): number => (deps.now ?? Date.now)();
  const askGit: AskGit = deps.trackedIgnored ?? trackedIgnored;

  async function readFalkor<T>(falkor: FalkorSession, run: () => Promise<T>): Promise<T> {
    const start = readNow();
    try {
      return await run();
    } catch (error: unknown) {
      throw storeFailure(error, {
        target: falkor.target,
        timeoutMs: storeSettings.queryTimeoutMs,
        elapsedMs: readNow() - start,
      });
    }
  }

  const falkorReadOf = ({ opened, target }: FalkorSession): FalkorRead => ({
    store: opened.store,
    target,
    timeoutMs: storeSettings.queryTimeoutMs,
  });

  /** readFalkor for an answer to the user: only from a whole graph (sprint 15D). */
  const readWholeOf = <T>(falkor: FalkorSession, run: () => Promise<T>): Promise<T> =>
    readFalkor(falkor, () => readWhole(falkorReadOf(falkor), run));

  const memoryVerifySource: VerifySource = {
    id: memory.id,
    // The seq inspect() reports as highWaterSeq, without its whole-graph digest and id list.
    asOfSeq: async () => (await memory.readShared()).seq,
    fileStates: () => memory.fileStates(),
    nodeKeys: (label) => memory.nodeKeys(label),
    staleNodes: () => memory.staleNodes(),
    readGraph: () => memory.readShared(),
  };

  function falkorVerifySource(falkor: FalkorSession): VerifySource {
    const { store } = falkor.opened;
    return {
      id: falkor.sink?.id ?? 'falkor',
      asOfSeq: () => Promise.resolve(-1),
      fileStates: () => readFalkor(falkor, () => store.fileStates()),
      nodeKeys: (label) => readFalkor(falkor, () => store.nodeKeys(label)),
      staleNodes: () => readFalkor(falkor, () => store.staleNodes()),
      readGraph: () => readFalkor(falkor, () => store.readAll()),
    };
  }

  /** The ids of the sinks a write session writes, in write order. */
  const writtenIds = (): readonly string[] => [
    memory.id,
    ...(falkorWrite?.sink !== undefined ? [falkorWrite.sink.id] : []),
    ...hostSinks.map((s) => s.id),
  ];
  const registry = createLanguageRegistry();
  for (const lang of BUILTIN_LANGUAGES) {
    registry.register(lang);
  }
  registry.freeze();
  const languageOf = (p: string): string | undefined => registry.languageForPath(p);
  const extractor = deps.extractor ?? createExtractor();
  const parseServiceOptions = {
    registry,
    ...(config.runtimeDir !== undefined ? { runtimeDir: config.runtimeDir } : {}),
  };
  const codeTier = createCodeTier({
    ...parseServiceOptions,
    tiers: { cfg: tierCfg },
    extractor,
    createParseService: deps.createParseService ?? createParseService,
  });
  const extractBuild = deps.extractBuild ?? createExtractBuild(() => codeTier.grammarLines());

  /** extractBuild for `index`: a rejection that is not an EngineError becomes one. */
  async function runExtractBuild(): Promise<string> {
    try {
      return await extractBuild();
    } catch (error: unknown) {
      if (error instanceof EngineError) throw error;
      const message = error instanceof Error ? error.message : String(error);
      throw new EngineError(
        { kind: 'engine-rejected', message: `extraction build: ${message}` },
        { cause: error },
      );
    }
  }

  const createLinks = deps.createResolvers ?? defaultResolvers;
  const processHost = deps.processHost ?? nodeProcessHost();
  const locateTyOf = deps.locateTy ?? hostDoesNotLookForTy;
  const createTyOf = deps.createTy ?? createTy;
  // The checker as the last index pass found it, and the Python files a watch's per-save pass
  // (the shipped chain) resolved since, which hold python-path's answers (decision 301).
  let checkerRecord: CheckerRecord = { state: 'off' };
  const withoutChecker = new Set<WorkspacePath>();
  // U9.1.3 (decision 542): the TypeScript checker's, the same way.
  const locateTs = deps.locateTypescript ?? hostDoesNotLookForTypescript;
  const createTs = deps.createTsChecker ?? createTsChecker;
  let tsCheckerRecord: CheckerRecord = { state: 'off' };
  const withoutTsChecker = new Set<WorkspacePath>();
  let resolveRecord: ResolveRecord | undefined;

  function recordResolve(outcome: ResolvePassOutcome, throughSeq: number): void {
    resolveRecord =
      outcome.kind === 'resolved'
        ? {
            kind: 'resolved',
            summary: outcome.summary,
            throughSeq,
            ...(outcome.failedFiles.length === 0 ? {} : { failedFiles: outcome.failedFiles }),
            ...(checkerRecord.state === 'off'
              ? {}
              : {
                  checker:
                    checkerRecord.state === 'on'
                      ? { ...checkerRecord, withoutChecker: [...withoutChecker] }
                      : checkerRecord,
                }),
            ...(tsCheckerRecord.state === 'off'
              ? {}
              : {
                  tsChecker:
                    tsCheckerRecord.state === 'on'
                      ? { state: 'on' as const, withoutChecker: [...withoutTsChecker] }
                      : tsCheckerRecord,
                }),
          }
        : { kind: 'failed', message: outcome.message, throughSeq };
  }

  /** A validator over `locate`'s interpreters (EngineDeps.locatePython); the caller disposes it. */
  function createValidator(locate: LocatePython): PythonValidator {
    // REAL (PV1a)
    return createPythonValidator({
      locate,
      host: processHost,
      cwd: tmpdir(),
      ...(deps.timers !== undefined ? { timers: deps.timers } : {}),
    });
  }

  async function writeAll(
    op: WriteOp,
    onAnswer?: (receipt: WriteReceipt) => void,
  ): Promise<WriteReceipt> {
    // Sequential by design: write each sink in order, never Promise.all.
    const first = await memory.write(op);
    const falkor = falkorWrite;
    if (falkor?.sink === undefined) {
      onAnswer?.(first);
    } else {
      const start = readNow();
      let receipt: WriteReceipt;
      try {
        // The memory store's receipt stays the one the report counts (decision 102). A torn batch
        // is a thrown StoreError (TIMEOUT), mapped below; it never returns a receipt.
        receipt = await falkor.sink.write(op);
      } catch (error: unknown) {
        throw storeFailure(error, {
          target: falkor.target,
          timeoutMs: storeSettings.queryTimeoutMs,
          elapsedMs: readNow() - start,
        });
      }
      onAnswer?.(receipt);
      // INV-13 "never silent": connect raised the seq floor above FalkorDB's stored seqs, so a
      // stale-seq here means another writer moved the file on since. Memory applied the write and
      // FalkorDB did not: the two now disagree, so the run fails rather than report success.
      // (revision-unchanged is fine: FalkorDB already holds that content.)
      if (
        first.applied &&
        (op.kind === 'replace-file' || op.kind === 'delete-file') &&
        receipt.notApplied?.reason === 'stale-seq'
      ) {
        throw new EngineError({
          kind: 'engine-rejected',
          message:
            `FalkorDB ${falkor.target.graph} refused ${op.kind} ${op.file} at seq ` +
            `${String(op.seq)} as stale (it holds seq ${String(receipt.notApplied.current)}): ` +
            'another writer is on this graph',
        });
      }
    }
    /* oxlint-disable no-await-in-loop */
    for (const sink of hostSinks) {
      await sink.write(op);
    }
    /* oxlint-enable no-await-in-loop */
    return first;
  }

  /** Issue 113: only FalkorDB has a limit; a dry run for it reports what the index would leave out. */
  const rowLimit = createRowLimit(
    config.consumers.store === 'falkor' ? storeSettings.maxRowsPerFile : undefined,
    (path) => memory.readFile(path),
  );

  /** What the stages of an index run (`./index-run`) take from this engine. */
  const indexDeps: IndexDeps = {
    memory,
    languageOf,
    codeTier,
    rowLimit,
    askGit,
    locatePython: deps.locatePython,
    createValidator,
    createLinks,
    processHost,
    locateTy: locateTyOf,
    createTy: createTyOf,
    outsideOfTy: deps.outsideOfTy ?? ((root) => outsideOfTy(root, {})),
    resetCheckers: () => {
      checkerRecord = { state: 'off' };
      withoutChecker.clear();
      tsCheckerRecord = { state: 'off' };
      withoutTsChecker.clear();
    },
    recordChecker: (checker, record) => {
      if (checker === 'python') checkerRecord = record;
      else tsCheckerRecord = record;
    },
    runExtractBuild,
    writeAll,
    storedGraph: () => {
      const held = falkorWrite;
      if (held === undefined) return undefined;
      const { store } = held.opened;
      return {
        fileStates: () => readFalkor(held, () => store.fileStates()),
        directories: () => readFalkor(held, () => store.nodeKeys('DIRECTORY')),
      };
    },
    recordPass: (outcome, lastCodeSeq) =>
      recordResolve(outcome, lastCodeSeq ?? resolveRecord?.throughSeq ?? -1),
    targetOf: (session) => falkorSessions.get(session)?.target ?? null,
    writtenIds,
  };

  /**
   * The TypeScript checker for one run (decisions 542 and 544), undefined unless
   * resolve.typescript.checker is fill: its link, already warming on the root, so TypeScript loads
   * its projects while the run walks and extracts; or why there is none.
   */
  function startTsChecker({ req, texts, warnings }: IndexContext): TsPass | undefined {
    const { root, resolve } = req.config;
    if (resolve?.typescript?.checker !== 'fill') return undefined;
    const location = locateTs(root);
    if (location.kind === 'unavailable') return location;
    const link = createTs({
      command: location.command,
      host: processHost,
      budget: {
        perSiteMs: resolve.checker?.perSiteMs ?? CHECKER_PER_SITE_MS,
        perFileMs: resolve.checker?.perFileMs ?? CHECKER_PER_FILE_MS,
        warmupMs: TS_WARMUP_MS,
      },
      // The TypeScript checker only ever fills (decision 542).
      outsideExternal: true,
      ...(texts === undefined ? {} : { readText: texts.readText, indexed: texts.indexed }),
      onWarning: (message) => warnings.push(message),
    });
    link.warm?.(root);
    return { kind: 'started', link };
  }

  /** runIndexWith, and the checker's process ended however it ends (a pass closes it itself). */
  async function runIndex(
    req: IndexRequest,
    onProgress: (progress: IndexProgress) => void,
    signal: AbortSignal,
  ): Promise<IndexRun> {
    if (req.resumeFrom !== null) {
      throw new Error('SEAT: resumeFrom: v1 index is not resumable; pass null');
    }
    const ctx = startIndex(req, onProgress, signal);
    const ts = startTsChecker(ctx);
    try {
      return await runIndexWith(ctx, ts);
    } finally {
      if (ts?.kind === 'started') await ts.link.close();
      ctx.texts?.drop();
    }
  }

  /**
   * Walks the workspace and writes one `merge-filesystem` op, followed by one `replace-file` per
   * extracted file (walk order) and one `delete-file` per removed path that held file-owned nodes
   * (with a session). With a session, reads the built-in memory store once so paths the walk did
   * not find for their label are removed across every sink (decisions 77, 101); a dry run
   * (`session === null`) reads nothing and writes `merge-filesystem` and `replace-file` ops (no
   * `delete-file`s) to a NullGraphStore.
   *
   * Configuration (sprint 87 part 1, controller decision 214 (a)): the walk's `onFile` first keeps
   * every file `isTsProjectFile` accepts, whatever its language, as `decodeConfigText` of its bytes
   * (`configTexts`, walk order). After the walk (sprint W1, controller decision 349b (a)),
   * `configUnread = await unreadLinkerFiles(configTexts, look, walk)`: `look(path)` through
   * `createWatchProbe(req.config.root)` (its `stat`, undefined or a directory: undefined; else
   * `isSymlink(path)`: a symlink; else a file of `sizeBytes`), `walk` the walk's own rules
   * (`createAdmission({ ...req.config, gitignore: the walk's }).check(path, 'file', sizeBytes)`, the
   * walk's .gitignore `ignores(path, false)`, `req.config.maxFileSizeBytes ?? DEFAULT_MAX_FILE_SIZE_BYTES`).
   * Then (sprint 11G, decisions 470 (e) and 473) the index reads every extends target
   * `buildTsProject` names (its `wanted` set) that the walk admitted and `configTexts` lacks,
   * through the same probe, repeating until none is new, so `IndexRun.configTexts` holds them.
   * Then `tsProject = buildTsProject(configTexts, req.config.root, configUnread)`; the pass is given
   * it (`ResolvePassOptions.tsProject`), and its `tsProjectWarnings` follow the code tier's failure
   * warnings, before any resolve-pass warning. `IndexRun.configTexts` is `configTexts` and
   * `IndexRun.configUnread` is `configUnread` (both empty for an interrupted run, which looks at
   * nothing).
   *
   * A failed resolve pass (loop 13 decisions 559, 560): the warning `resolve pass failed: <message>`,
   * the files written without resolve edges, and, when the pass left any file unresolved
   * (`ResolvePassOutcome.unresolved`), one `mark-stale` after every other write, with the next write
   * seq: each of those files, `stale_reason` the warning's text. It is written as the others are (dry
   * run included) and counted from its receipt; it is not a code-tier write for `recordPass`.
   * `IndexRun.unresolved` is those files, `[]` otherwise.
   *
   * A file that failed alone (loop 13 decision 562; `ResolvePassOutcome.failedFiles`): it alone is
   * written without resolve edges, and it is marked the same way, `stale_reason` `resolve failed:
   * <message>`. One warning per message names its files. `IndexRun.failedFiles` is those files.
   *
   * A covered file the code tier did not extract (decisions 258, 259; C-PARSE, C-STORE INV-26): in
   * its place among the replace-files (walk order), `errorFileOp(path, revision_id, seq,
   * errorReason(code, message))` with the next write seq, written as the others are (dry run
   * included) and counted in nodesWritten and edgesWritten from its receipt. Its report entry has 0
   * nodes and 0 edges; applied, it holds no code (heldCode drops it); it is never a held file.
   *
   * A file of more rows than one FalkorDB write takes (issue 113, `./row-limit`; no limit unless the store is
   * FalkorDB, and a dry run for it counts). Over the limit without the pass's edges, it is a file the code tier
   * did not extract, its code `too-many-rows`: judged after the configuration is read, so neither CPython nor
   * the pass sees it, and warned of then. Over the limit only with them, it is a file that failed alone. A
   * manifest over the limit is an error FILE that holds no manifest, with a warning of its own. Each message
   * says the rows, the limit and the key that raises it.
   *
   * BMO-188 (controller decisions 348b, 348c): unreadable is never deleted. U is the walk's
   * `unreadable`. A path is COVERED by U when it is an entry's path, or lies under an entry whose
   * `entry` is `'directory'` (`<dir>/...`; every path when that directory is the root `'.'`).
   * - The root in U: rejects, right after the walk and before any write, with EngineError
   *   `{ kind: 'workspace', path: req.config.root, message: 'workspace root cannot be read: <root>:
   *   <reason>' }`.
   * - stalePaths leaves out every path U covers: nothing stored there is removed, and no delete-file
   *   is sent for it.
   * - With a session, every stored FILE U covers that the walk did not emit and whose stored revision
   *   is not empty (FalkorDB's fileStates when the session opened FalkorDB, else the memory store's
   *   FILE `revision_id`) is KEPT. The merge-filesystem op carries its row as filesystemTier writes a
   *   walked file's, at its stored revision (`{ path, name, language: languageOf(path) ?? null,
   *   content_hash, revision_id }`, both hashes the stored revision), with its HAS_ENTRY link from its
   *   parent, after the walk's files, in code-unit path order: a store that did not hold it (the
   *   memory store of a fresh process) then holds it as stored, and one that did is unchanged. A kept
   *   FILE whose language the code tier covers then becomes an error FILE: `errorFileOp(path,
   *   storedRevision, seq, 'unreadable: ' + reason, build)`, `reason` the covering entry's, written
   *   after the walked files' replace-files and before any delete-file, in code-unit path order, each
   *   with the next write seq, counted in nodesWritten and edgesWritten, and dropped from heldCode when
   *   applied. No kept FILE is in `files`.
   * - With a session, every stored DIRECTORY (the memory store's, and FalkorDB's DIRECTORY keys when
   *   the session opened FalkorDB) strictly under an unreadable directory is written by the
   *   merge-filesystem op with `status: 'error'` and its HAS_ENTRY link from its parent: the op is
   *   built from filesystemTier of the walk with `{ path, parent, unreadable: reason }` appended to
   *   its directories for each, in code-unit path order.
   * - extractBuild is asked when a file is covered, as before, or when an error FILE above is written.
   * - An unreadable file `isTsProjectFile` accepts enters `configTexts`, and one `isPythonProjectFile`
   *   accepts enters `pyprojectTexts`, as `undefined` (unknown, with their own warnings).
   * - `report.unreadable` is U sorted by path in code-unit order. When U is not empty, the report's
   *   FIRST warning (an interrupted run's and a dry run's too) is
   *   `unreadable, so nothing stored at or under them was removed: <path> (<reason>), ...`, one item per
   *   entry of `report.unreadable`, in its order, joined by `, `.
   */
  async function runIndexWith(ctx: IndexContext, ts: TsPass | undefined): Promise<IndexRun> {
    const { req, signal } = ctx;
    const walked = finishWalk(indexDeps, ctx, await walkFiles(indexDeps, ctx));
    if (signal.aborted) return interruptedRun(indexDeps, ctx, walked);
    const configuration = await readConfiguration(indexDeps, ctx, walked.result);
    refuseOversized(indexDeps, ctx, configuration, walked);
    const judged = await judgeFiles(indexDeps, ctx, walked.pythonTargets);
    const pass = await resolveFiles(indexDeps, ctx, configuration, judged.extractedFiles, ts);
    // A stop while files are read, or while ty is downloaded, writes nothing either (C-CLI I-27).
    if (signal.aborted) return interruptedRun(indexDeps, ctx, walked);
    const stages: IndexStages = {
      walked: atReadRevisions(walked, configuration),
      configuration,
      judged,
      pass,
    };
    const write = () => writeGraph(indexDeps, ctx, stages);
    const falkor = req.session === null ? undefined : falkorWrite;
    const written = await (falkor === undefined
      ? write()
      : writeWhole(falkorReadOf(falkor), (run) => readFalkor(falkor, run), write));
    return finishedRun(indexDeps, ctx, stages, written);
  }

  return {
    identity: {
      name: '@cpg/engine',
      version: config.version,
      languages: registry.ids(),
    },

    async connect(
      target: StoreTarget,
      opts: { readonly readOnly: boolean; readonly rebuild?: boolean },
    ): Promise<EngineSession> {
      // REAL. consumers.store 'falkor': FalkorDB opens first (the call most likely to fail, so a
      // refusal opens no sink); a write session composes it into the sinks writeAll writes, after
      // memory (U5.1.2); a read session opens it read-only (no key created, I-17) for read().
      let falkor: FalkorSession | undefined;
      const { rebuild = false } = opts;
      if (rebuild && (opts.readOnly || config.consumers.store !== 'falkor')) {
        throw new EngineError({
          kind: 'engine-rejected',
          message: 'only a write session of the falkor store has a graph key to rebuild',
        });
      }
      if (config.consumers.store === 'falkor') {
        if (!opts.readOnly && falkorWrite !== undefined) {
          throw new EngineError({
            kind: 'engine-rejected',
            message: `a FalkorDB write session to ${falkorWrite.target.graph} is already open on this engine`,
          });
        }
        let opened: OpenedCpgStore;
        try {
          opened = await openFalkor(
            falkorConfigOf(target, storeSettings),
            opts.readOnly
              ? { readOnly: true }
              : {
                  readOnly: false,
                  bootstrapOptions: {
                    tiers: tierCfg ? ['cfg'] : [],
                    ...(rebuild ? { rebuild } : {}),
                  },
                },
          );
        } catch (error: unknown) {
          throw unavailable(target, error);
        }
        const dialled: StoreTarget = { ...opened.endpoint, graph: target.graph };
        let sink: EngineSink | undefined;
        if (!opts.readOnly) {
          try {
            sink = composeFalkorSink(opened);
            // FalkorDB keeps FILE.code_seq across processes; this process's seqs start above the
            // highest one it holds, or every write after the first run is refused as stale (INV-13).
            let storedSeq = -1;
            for (const state of await opened.store.fileStates()) {
              storedSeq = Math.max(storedSeq, state.seq);
            }
            memory.raiseWriteSeq(storedSeq);
          } catch (error: unknown) {
            await opened.close();
            throw unavailable(target, error);
          }
        }
        falkor = { opened, target: dialled, sink };
        if (sink !== undefined) falkorWrite = falkor;
      }
      /* oxlint-disable no-await-in-loop */
      for (const sink of sinks) {
        await sink.open();
      }
      /* oxlint-enable no-await-in-loop */
      const session: EngineSession = {
        target: falkor?.target ?? target,
        async close(): Promise<void> {
          try {
            /* oxlint-disable no-await-in-loop */
            for (const sink of sinks) {
              await sink.close();
            }
            /* oxlint-enable no-await-in-loop */
          } finally {
            if (falkor !== undefined) {
              if (falkorWrite === falkor) falkorWrite = undefined;
              await falkor.opened.close();
            }
          }
        },
      };
      if (falkor !== undefined) falkorSessions.set(session, falkor);
      return session;
    },

    async index(
      req: IndexRequest,
      onProgress: (progress: IndexProgress) => void,
      signal: AbortSignal,
    ): Promise<IndexReport> {
      return (await runIndex(req, onProgress, signal)).report;
    },

    watch(
      req: WatchRequest,
      onEvent: (event: WatchEvent) => void,
      signal: AbortSignal,
    ): Promise<void> {
      const backend = deps.watchBackend ?? createParcelWatchBackend({ now: readNow, realpath });
      // REAL (PV1a): one validator for the watch's life.
      const validator =
        deps.locatePython !== undefined ? createValidator(deps.locatePython) : undefined;
      const workspace = new PassWorkspace();
      const watching = runWatch(
        {
          runIndex,
          write: writeAll,
          languageOf,
          codeTier,
          rowLimit,
          extractBuild,
          nextWriteSeq: () => memory.nextWriteSeq(),
          resolvePass: async (files, held, resolve, tsProject, cascade, extra) => {
            const outcome = await runResolvePass(files, {
              rootPath: req.config.root,
              sourceRoots: req.config.resolve?.python?.sourceRoots ?? 'auto',
              tsProject,
              createLinks,
              held,
              resolve,
              workspace,
              refuses: rowLimit.refuses(() => packageScopeOf(tsProject, extra?.projects?.now)),
              ...(cascade !== undefined ? { cascade } : {}),
              ...(extra?.tallies !== undefined ? { tallies: extra.tallies } : {}),
              ...(extra?.stale !== undefined ? { stale: extra.stale } : {}),
              ...(extra?.failed !== undefined ? { failed: extra.failed } : {}),
              ...(extra?.budget !== undefined ? { budget: extra.budget } : {}),
              ...(extra?.ambient !== undefined ? { ambient: extra.ambient } : {}),
              ...(extra?.projects !== undefined ? { projects: extra.projects } : {}),
            });
            if (checkerRecord.state === 'on' && outcome.kind === 'resolved') {
              const next = new Set<WorkspacePath>();
              for (const [path, batch] of outcome.batches) {
                if (!/\.pyi?$/.test(path)) continue;
                if (withoutChecker.has(path) || held.get(path) !== batch) next.add(path);
              }
              withoutChecker.clear();
              for (const path of next) withoutChecker.add(path);
            }
            if (tsCheckerRecord.state === 'on' && outcome.kind === 'resolved') {
              const next = new Set<WorkspacePath>();
              for (const [path, batch] of outcome.batches) {
                if (!TS_CHECKED.test(path) || TS_DECLARATION.test(path)) continue;
                if (withoutTsChecker.has(path) || held.get(path) !== batch) next.add(path);
              }
              withoutTsChecker.clear();
              for (const path of next) withoutTsChecker.add(path);
            }
            return outcome;
          },
          readFile: (file) => memory.readFile(file),
          recordResolve,
          backend,
          now: readNow,
          ...(deps.timers !== undefined ? { timers: deps.timers } : {}),
          ...(validator !== undefined
            ? { validatePython: (targets, files) => validateFiles(validator, targets, files) }
            : {}),
        },
        req,
        onEvent,
        signal,
      );
      return validator === undefined ? watching : watching.finally(() => validator.dispose());
    },

    async verify(
      session: EngineSession,
      verifyConfig: VerifyConfig,
      expected: IndexReport | null,
    ): Promise<VerifyReport> {
      // REAL for a memory session: the built-in memory store (VerifySource over its reads).
      // REAL (sprint 81, controller decision 198b): a session falkorSessions holds (read or write)
      // verifies the FalkorStore it opened: asOfSeq -1 (no read), its fileStates, nodeKeys,
      // staleNodes and readAll, id the write session's sink id else 'falkor', every store failure
      // classified by storeFailure (C-CLI I-18).
      if (expected !== null) {
        throw new Error(
          'SEAT: verify against an expected IndexReport lands with its first caller (C-CLI Q9)',
        );
      }
      const falkor = falkorSessions.get(session);
      const source = falkor !== undefined ? falkorVerifySource(falkor) : memoryVerifySource;
      const verified = (): Promise<VerifyReport> =>
        verifyStore(source, verifyConfig, languageOf, resolveRecord, extractBuild, askGit);
      return falkor === undefined ? verified() : readWholeOf(falkor, verified);
    },

    async inspect(session: EngineSession, _config: IndexConfig): Promise<GraphPayload> {
      // REAL for a memory session: the built-in memory store whole (MemoryStore.readAll).
      // REAL (sprint 81, controller decision 198b): a session falkorSessions holds reads its
      // FalkorStore whole (FalkorStore.readAll), failures classified by storeFailure.
      const falkor = falkorSessions.get(session);
      if (falkor !== undefined) {
        return readWholeOf(falkor, () => falkor.opened.store.readAll());
      }
      return memory.readAll();
    },

    async inspectShared(session: EngineSession, _config: IndexConfig): Promise<GraphPayload> {
      // REAL: inspect without the copy for a memory session (MemoryStore.readShared); a falkor
      // session's readAll is already fresh per call.
      const falkor = falkorSessions.get(session);
      if (falkor !== undefined) {
        return readWholeOf(falkor, () => falkor.opened.store.readAll());
      }
      return memory.readShared();
    },

    async read(
      session: EngineSession,
      cypher: string,
      timeoutMs: number,
      params?: Readonly<Record<string, unknown>>,
    ): Promise<QueryResult> {
      // REAL: ALWAYS read-only; FalkorStore.read is GRAPH.RO_QUERY (C-CLI I-17).
      const falkor = falkorSessions.get(session);
      if (falkor === undefined) {
        throw new EngineError({
          kind: 'engine-rejected',
          message:
            'cpg query needs the falkor store: this session holds only the in-memory store (consumers.store is memory)',
          query: cypher,
        });
      }
      return readQuery(falkor.opened.store, falkor.target, cypher, timeoutMs, readNow, params);
    },

    doctor(doctorConfig: DoctorConfig, env: DoctorEnv): Promise<DoctorReport> {
      // REAL
      const probes: DoctorProbes = {
        detectDocker,
        ping,
        openFalkor,
        // The code tier's own parser, built afresh: the check disposes it (decision 199c).
        startParser: () => (deps.createParseService ?? createParseService)(parseServiceOptions),
        ...deps.doctorProbes,
      };
      return runDoctor(doctorConfig, env, probes);
    },

    schema(): SchemaDocInput {
      // REAL
      return CPG_SCHEMA;
    },
  };
}
