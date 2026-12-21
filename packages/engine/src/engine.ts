// createEngine: the engine's one constructor. Only a front door (apps/*) calls it (03-architecture §2
// rule 3, check-deps rule engine-call-site); this package defines it and never calls it.

import { realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { detectDocker, ping } from '@cpg/falkordb-service';
import { createExtractor, type ExtractedFile, type Extractor } from '@cpg/extract';
import {
  CPG_SCHEMA,
  isWorkspacePath,
  NODE_LABELS,
  WORKSPACE_ROOT,
  type GraphPayload,
  type SchemaDocInput,
  type WorkspacePath,
} from '@cpg/model';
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
  createBasedpyright,
  createTsChecker,
  hostDoesNotLook,
  hostDoesNotLookForTypescript,
  nodeProcessHost,
  type CheckerLinkOptions,
  type CheckerLocation,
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
  toWriteOp,
  type EdgeRow,
  type OpenedCpgStore,
  type GraphStore,
  type NodeRow,
  type WriteOp,
  type WriteReceipt,
} from '@cpg/store';
import { createParcelWatchBackend, type TimerApi, type WatchBackend } from '@cpg/watch';
import {
  attachSourceFile,
  createCodeTier,
  errorFileOp,
  errorReason,
  failureWarnings,
  type CodeTierFailure,
  type CodeTierResult,
} from './code-tier';
import { createExtractBuild } from './build-stamp';
import { runDoctor, type DoctorProbes } from './doctor';
import { createFalkorSink } from './falkor-sink';
import { fillAdapter } from './fill-adapter';
import { isNpmManifest, npmManifestOp } from './manifests';
import { attachPackageImports, packageScopeOf } from './package-imports';
import { pypiManifestOp } from './pyproject-manifest';
import {
  DEFAULT_STORE_SETTINGS,
  EngineError,
  falkorConfigOf,
  readQuery,
  storeFailure,
  unavailable,
  type EngineStoreSettings,
  type OpenFalkor,
} from './falkor-session';
import { createNullGraphStore } from './null-graph-store';
import { compactFile, type HeldFile } from './held-files';
import type {
  ConsumerSwitches,
  CpgEngine,
  DoctorConfig,
  DoctorEnv,
  DoctorReport,
  EngineSession,
  FloorUnknown,
  IndexConfig,
  IndexedFile,
  IndexProgress,
  IndexReport,
  IndexRequest,
  IndexPythonReport,
  IndexWalk,
  NewerSyntax,
  PythonTargetReport,
  PythonValidityReport,
  QueryResult,
  StoreTarget,
  VerifyConfig,
  VerifyReport,
  WatchEvent,
  WatchRequest,
} from './port';
import {
  runResolvePass,
  type ResolvedFile,
  type ResolvePassOutcome,
  type ResolverOptions,
  type SourceRootsSetting,
} from './resolve-pass';
import { isPythonProjectFile } from './python-projects';
import {
  buildPythonTargets,
  isPyprojectFile,
  type PythonTarget,
  type PythonTargets,
} from './python-versions';
import {
  buildTsProject,
  decodeConfigText,
  isTsProjectFile,
  tsProjectWarnings,
  unreadLinkerFiles,
  type LinkerWalk,
} from './ts-project';
import { verifyStore, type CheckerRecord, type ResolveRecord, type VerifySource } from './verify';
import { readAmbient } from './ambient';
import { createAdmission } from './walker/admission';
import { DEFAULT_MAX_FILE_SIZE_BYTES } from './walker/defaults';
import { filesystemTier, type FilesystemTier, type TierFile } from './walker/filesystem-tier';
import {
  walkWorkspace,
  type UnreadablePath,
  type WalkedDirectory,
  type WalkedFile,
  type WalkResult,
} from './walker/walker';
import { runWatch, type IndexRun } from './watch';
import { createWatchProbe, lookLinkerFile, type NodeWatchProbe } from './watch-probe';

export interface EngineConfig {
  /** identity.version: the front door's manifest version, never a literal (C-CLI I-13). */
  readonly version: string;
  /** The resolved switches: the engine builds only the sinks they enable (owner decision 5). */
  readonly consumers: ConsumerSwitches;
  /**
   * The store settings beside the target (CpgConfigInput's store.mode and queryTimeoutMs), read only
   * when consumers.store is 'falkor'. Absent: remote mode, 30000 ms (DEFAULT_STORE_SETTINGS).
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
   * The host the basedpyright checker is spawned through (sprint 91a, decision 301). Default:
   * `nodeProcessHost()`.
   */
  readonly processHost?: ProcessHost;
  /**
   * Where the checker's server is, asked once per index pass while resolve.python.basedpyright is
   * auto. The engine reads no environment: the composition root passes decision 141 over its own
   * (`locateBasedpyright` over its environment, `isFileSync`). Default: unavailable, `this host does
   * not look for basedpyright-langserver`.
   */
  readonly locateChecker?: () => CheckerLocation;
  /**
   * Builds the checker link for one index pass. Default: `createBasedpyright` (BasedpyrightResolver
   * on `[command, '--stdio']`).
   */
  readonly createChecker?: (options: CheckerLinkOptions) => Resolver;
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
 * Turns a walked filesystem tier into ONE `merge-filesystem` WriteOp, carrying `removals` for any
 * stale store paths to drop before upserting (decision 77; empty on dry runs).
 */
function toMergeFilesystemOp(
  tier: FilesystemTier,
  removals: readonly WorkspacePath[] = [],
): WriteOp {
  const directories: NodeRow[] = [];
  const files: NodeRow[] = [];
  const byId = new Map<string, NodeRow>();

  for (const node of tier.nodes) {
    const path = node.data?.['path'];
    if (typeof path !== 'string') continue;
    if (node.type !== 'DIRECTORY' && node.type !== 'FILE') continue;
    const row: NodeRow = { label: node.type, key: path, properties: { ...node.data } };
    if (node.type === 'DIRECTORY') directories.push(row);
    else files.push(row);
    byId.set(node.id, row);
  }

  const links: EdgeRow[] = [];
  for (const edge of tier.edges) {
    if (edge.type !== 'HAS_ENTRY') continue;
    const from = byId.get(edge.source);
    const to = byId.get(edge.target);
    if (from === undefined || to === undefined) continue;
    links.push({
      type: 'HAS_ENTRY',
      fromLabel: 'DIRECTORY',
      fromKey: from.key,
      toLabel: to.label,
      toKey: to.key,
      properties: {},
    });
  }

  return { kind: 'merge-filesystem', directories, files, links, moves: [], removals };
}

/**
 * Paths the store still holds as FILE or DIRECTORY nodes that the walk did not find for that label
 * (decision 77, S25-2): never the root `'.'` (C-STORE INV-7), never non-workspace paths, no
 * duplicates. Every other node type is ignored.
 *
 * Owner decisions 290 and 291 (sprint 89g): `stored` is what the FalkorDB store holds, and a fresh
 * index removes it too. Every stored file path the walk did not find as a file (a path only code
 * nodes hold included) and every stored directory path it did not find as a directory is a removal,
 * never `'.'`, only workspace paths.
 */
function stalePaths(
  payload: GraphPayload,
  walk: WalkResult,
  stored: { readonly files: readonly string[]; readonly directories: readonly string[] } = {
    files: [],
    directories: [],
  },
): readonly WorkspacePath[] {
  const walkedFiles = new Set<string>(walk.files.map((file) => file.path));
  const walkedDirs = new Set<string>(walk.directories.map((dir) => dir.path));
  const removals = new Set<WorkspacePath>();
  for (const node of payload.nodes) {
    if (node.type !== 'FILE' && node.type !== 'DIRECTORY') continue;
    const path = node.data?.['path'];
    if (typeof path !== 'string' || path === WORKSPACE_ROOT || !isWorkspacePath(path)) continue;
    if (node.type === 'FILE' ? !walkedFiles.has(path) : !walkedDirs.has(path)) {
      removals.add(path);
    }
  }
  for (const path of stored.files) {
    if (path !== WORKSPACE_ROOT && isWorkspacePath(path) && !walkedFiles.has(path)) {
      removals.add(path);
    }
  }
  for (const path of stored.directories) {
    if (path !== WORKSPACE_ROOT && isWorkspacePath(path) && !walkedDirs.has(path)) {
      removals.add(path);
    }
  }
  return [...removals];
}

const FILE_OWNED_LABELS: ReadonlySet<string> = new Set(
  NODE_LABELS.filter((spec) => spec.ownership === 'file-owned').map((spec) => spec.label),
);

/** A stored FILE an unreadable path covers, written as an error FILE at its stored revision. */
interface KeptError {
  readonly path: WorkspacePath;
  readonly revision: string;
  readonly reason: string;
}

const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The path up to its last '/', else the root; undefined when that is not a workspace path. */
function parentOf(path: string): WorkspacePath | undefined {
  const slash = path.lastIndexOf('/');
  const parent = slash === -1 ? WORKSPACE_ROOT : path.slice(0, slash);
  return isWorkspacePath(parent) ? parent : undefined;
}

interface CodeTierEntry {
  readonly file: WalkedFile & { readonly language: string };
  readonly result: CodeTierResult;
}

/**
 * File-owned node ids grouped by their `data.file` string in `payload` order (decisions 101, 102):
 * decides which removed paths need a `delete-file` op and seeds `IndexRun.heldCode`.
 */
function heldCodeFromPayload(payload: GraphPayload): Map<WorkspacePath, string[]> {
  const held = new Map<WorkspacePath, string[]>();
  for (const node of payload.nodes) {
    if (!FILE_OWNED_LABELS.has(node.type)) continue;
    const file = node.data?.['file'];
    if (typeof file !== 'string' || !isWorkspacePath(file)) continue;
    const ids = held.get(file);
    if (ids !== undefined) {
      ids.push(node.id);
    } else {
      held.set(file, [node.id]);
    }
  }
  return held;
}

/**
 * Reads, into `texts`, every extends target `buildTsProject` names (its `wanted` set) that the walk
 * admitted and `texts` lacks, until none is new (decisions 470 (e) and 473): a target may itself
 * extend another. A file the probe cannot read is held as `undefined`.
 */
async function readExtendsTargets(
  texts: Map<WorkspacePath, string | undefined>,
  root: string,
  unread: ReadonlyMap<WorkspacePath, string>,
  admitted: ReadonlySet<WorkspacePath>,
  probe: NodeWatchProbe,
): Promise<void> {
  for (;;) {
    const wanted = new Set<WorkspacePath>();
    buildTsProject(texts, root, unread, wanted);
    const fresh = [...wanted].filter((path) => !texts.has(path) && admitted.has(path));
    if (fresh.length === 0) return;
    // oxlint-disable-next-line no-await-in-loop -- each round's reads name the next round's targets
    const read = await Promise.all(
      fresh.map(async (path) => {
        try {
          return decodeConfigText(await probe.read(path));
        } catch {
          return undefined;
        }
      }),
    );
    fresh.forEach((path, index) => texts.set(path, read[index]));
  }
}

function byPath(a: { path: string }, b: { path: string }): number {
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
}

function targetRank(t: PythonTarget): number {
  return t.source === 'config' ? 0 : t.source === 'default' ? 2 : 1;
}

/**
 * REAL (BMO-160 1a R3, R7, R8): IndexReport.python over the walk's Python files. Targets: one entry per
 * distinct target object, `config` first, then pyproject paths by code unit, `default` last. A file with
 * a syntaxError is floor-unknown and never newer-syntax; the others are newer-syntax when their floor
 * is after their target's first release. Both lists are in path order.
 */
function pythonReport(
  walked: readonly WalkedFile[],
  targets: PythonTargets,
  extracted: readonly ExtractedFile[],
  syntaxErrors: ReadonlyMap<WorkspacePath, string>,
): Omit<IndexPythonReport, 'validity'> {
  const floors = new Map<WorkspacePath, NonNullable<ExtractedFile['pythonFloor']>>();
  for (const file of extracted) {
    if (file.pythonFloor !== undefined) floors.set(file.path, file.pythonFloor);
  }
  const counts = new Map<PythonTarget, number>();
  const newerSyntax: NewerSyntax[] = [];
  const floorUnknown: FloorUnknown[] = [];
  const pythonFiles = walked.filter((f) => f.language === 'python').toSorted(byPath);
  for (const file of pythonFiles) {
    const target = targets.targetOf(file.path);
    counts.set(target, (counts.get(target) ?? 0) + 1);
    const lowest = target.releases[0];
    const damage = syntaxErrors.get(file.path);
    if (damage !== undefined) {
      floorUnknown.push({ path: file.path, damagedAt: damage.split(' ')[0] ?? damage });
      continue;
    }
    const floor = floors.get(file.path);
    if (floor !== undefined && lowest !== undefined && floor.release > lowest) {
      newerSyntax.push({
        path: file.path,
        floor: floor.release,
        form: floor.form,
        at: floor.at,
        lowest,
      });
    }
  }
  const reports: PythonTargetReport[] = [...counts]
    .toSorted(
      ([a], [b]) =>
        targetRank(a) - targetRank(b) || (a.source < b.source ? -1 : a.source > b.source ? 1 : 0),
    )
    .map(([t, files]) => ({ source: t.source, releases: t.releases, note: t.note, files }));
  return { targets: reports, newerSyntax, floorUnknown };
}

/**
 * U9.1.3 (decision 542): the TypeScript checker's warm-up cap. LanguageServer.ready() returns at the
 * server's load end, so the cap costs only what a load takes; it is large because the server answers
 * nothing while it builds its projects' programs, and a site asked before that times out.
 */
const TS_WARMUP_MS = 60_000;
/** One index run's TypeScript checker: its link, or why there is none. */
type TsPass =
  | { readonly kind: 'started'; readonly link: WarmResolver }
  | Extract<CheckerLocation, { readonly kind: 'unavailable' }>;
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
  const locateChecker = deps.locateChecker ?? hostDoesNotLook;
  const createChecker = deps.createChecker ?? createBasedpyright;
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
            ...(checkerRecord.state === 'off'
              ? {}
              : {
                  checker:
                    checkerRecord.state === 'on'
                      ? { state: 'on' as const, withoutChecker: [...withoutChecker] }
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

  async function writeAll(op: WriteOp): Promise<WriteReceipt> {
    // Sequential by design: write each sink in order, never Promise.all.
    const first = await memory.write(op);
    const falkor = falkorWrite;
    if (falkor?.sink !== undefined) {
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

  /**
   * The TypeScript checker for one run (decisions 542 and 544), undefined unless
   * resolve.typescript.checker is fill: its link, already warming on the root, so TypeScript loads
   * its projects while the run walks and extracts; or why there is none.
   */
  function startTsChecker({ root, resolve }: IndexRequest['config']): TsPass | undefined {
    if (resolve?.typescript?.checker !== 'fill') return undefined;
    const location = locateTs(root);
    if (location.kind === 'unavailable') return location;
    const link = createTs({
      command: location.command,
      host: processHost,
      budget: {
        perSiteMs: resolve.perSiteMs ?? 250,
        perFileMs: resolve.perFileMs ?? 900,
        warmupMs: TS_WARMUP_MS,
      },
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
    const ts = startTsChecker(req.config);
    try {
      return await runIndexWith(req, onProgress, signal, ts);
    } finally {
      if (ts?.kind === 'started') await ts.link.close();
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
   * A covered file the code tier did not extract (decisions 258, 259; C-PARSE, C-STORE INV-26): in
   * its place among the replace-files (walk order), `errorFileOp(path, revision_id, seq,
   * errorReason(code, message))` with the next write seq, written as the others are (dry run
   * included) and counted in nodesWritten and edgesWritten from its receipt. Its report entry has 0
   * nodes and 0 edges; applied, it holds no code (heldCode drops it); it is never a held file.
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
  async function runIndexWith(
    req: IndexRequest,
    onProgress: (progress: IndexProgress) => void,
    signal: AbortSignal,
    ts: TsPass | undefined,
  ): Promise<IndexRun> {
    if (req.resumeFrom !== null) {
      throw new Error('SEAT: resumeFrom: v1 index is not resumable; pass null');
    }
    const start = performance.now();
    const codeResults: CodeTierEntry[] = [];
    const configTexts = new Map<WorkspacePath, string | undefined>();
    const pyprojectTexts = new Map<WorkspacePath, string | undefined>();
    // The bytes of each extracted Python file, held only to be judged (PV1a).
    const pythonBytes = new Map<WorkspacePath, Uint8Array>();
    const { locatePython } = deps;
    const walkResult = await walkWorkspace({
      root: req.config.root,
      languageOf,
      ...(req.config.include !== undefined ? { include: req.config.include } : {}),
      ...(req.config.exclude !== undefined ? { exclude: req.config.exclude } : {}),
      ...(req.config.maxFileSizeBytes !== undefined
        ? { maxFileSizeBytes: req.config.maxFileSizeBytes }
        : {}),
      onFile: async (file, bytes) => {
        if (isTsProjectFile(file.path)) configTexts.set(file.path, decodeConfigText(bytes));
        if (isPythonProjectFile(file.path)) pyprojectTexts.set(file.path, decodeConfigText(bytes));
        if (signal.aborted || file.language === null || !codeTier.covers(file.language)) {
          return;
        }
        const coveredFile: WalkedFile & { readonly language: string } = {
          ...file,
          language: file.language,
        };
        const result = await codeTier.run(coveredFile, bytes);
        codeResults.push({ file: coveredFile, result });
        if (
          locatePython !== undefined &&
          coveredFile.language === 'python' &&
          result.kind === 'extracted'
        ) {
          pythonBytes.set(coveredFile.path, bytes);
        }
      },
    });
    const rootEntry = walkResult.unreadable.find((entry) => entry.path === WORKSPACE_ROOT);
    if (rootEntry !== undefined) {
      throw new EngineError({
        kind: 'workspace',
        path: req.config.root,
        message: `workspace root cannot be read: ${req.config.root}: ${rootEntry.reason}`,
      });
    }
    onProgress({ phase: 'walked', filesTotal: walkResult.files.length });

    for (const entry of walkResult.unreadable) {
      if (entry.entry !== 'file') continue;
      if (isTsProjectFile(entry.path) && !configTexts.has(entry.path)) {
        configTexts.set(entry.path, undefined);
      }
      if (isPythonProjectFile(entry.path) && !pyprojectTexts.has(entry.path)) {
        pyprojectTexts.set(entry.path, undefined);
      }
    }
    const unreadable = walkResult.unreadable.toSorted((a, b) =>
      a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
    );
    const coveringOf = (path: string): UnreadablePath | undefined =>
      unreadable.find(
        (entry) =>
          entry.path === path ||
          (entry.entry === 'directory' &&
            (entry.path === WORKSPACE_ROOT || path.startsWith(`${entry.path}/`))),
      );

    const { stats } = walkResult;
    const walk: IndexWalk = {
      filesSeen: stats.filesSeen,
      filesIndexed: walkResult.files.length - stats.filesUnsupported,
      filesExcluded: stats.filesExcluded,
      filesUnsupported: stats.filesUnsupported,
      filesTooLarge: stats.filesTooLarge,
      filesFailed: stats.filesFailed,
    };

    const warnings: string[] = [];
    if (unreadable.length > 0) {
      warnings.push(
        'unreadable, so nothing stored at or under them was removed: ' +
          unreadable.map((entry) => `${entry.path} (${entry.reason})`).join(', '),
      );
    }
    const uncovered = new Set<string>();
    for (const file of walkResult.files) {
      if (file.language !== null && !codeTier.covers(file.language)) {
        uncovered.add(file.language);
      }
    }
    if (uncovered.size > 0) {
      const langs = [...uncovered].toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      warnings.push(
        `no extractor for ${langs.join(', ')} (C-PARSE Q2: parseable, not extractable): FILE tier only`,
      );
    }

    const reportedFailures = new Set<string>();
    const failures: CodeTierFailure[] = [];
    for (const entry of codeResults) {
      if (entry.result.kind === 'failed') {
        failures.push({
          path: entry.file.path,
          language: entry.file.language,
          code: entry.result.code,
          message: entry.result.message,
        });
      }
    }
    warnings.push(...failureWarnings(failures, reportedFailures));

    // REAL (PV1a): one value for the report, the judging and the watch.
    const pythonTargets = buildPythonTargets(pyprojectTexts, req.config.pythonRequiresPython);

    if (signal.aborted) {
      if (walk.filesIndexed === 0) {
        warnings.push(`no files indexed under ${req.config.root}`);
      }
      return {
        report: {
          root: req.config.root,
          walk,
          files: [],
          nodesWritten: 0,
          edgesWritten: 0,
          durationMs: performance.now() - start,
          dryRun: req.session === null,
          interrupted: true,
          warnings,
          // REAL: nothing was written, so no target was.
          target: null,
          consumers: [],
          // REAL (BMO-160 1a R3, R8): an interrupted run reports no Python target and no file.
          // REAL (PV1a): an interrupted run judges nothing.
          python: {
            targets: [],
            newerSyntax: [],
            floorUnknown: [],
            validity: { state: locatePython !== undefined ? 'on' : 'off', releases: [] },
          },
          unreadable,
        },
        walk: walkResult,
        // REAL
        heldCode: new Map(),
        reportedFailures,
        heldFiles: new Map(),
        resolved: new Map(),
        configTexts: new Map(),
        configUnread: new Map(),
        pyprojectTexts: new Map(),
        // REAL (BMO-237, decision 428): an interrupted run reads no ambient file.
        ambient: new Map(),
        ambientRevisions: new Map(),
        // REAL (PV1a)
        pythonTargets,
      };
    }

    // REAL (BMO-237, decision 428): each source .d.ts's augmentation channel, no node.
    const { channels: ambient, revisions: ambientRevisions } = await readAmbient(
      req.config,
      languageOf,
      codeTier,
    );

    const linkerProbe = createWatchProbe(req.config.root);
    const linkerAdmission = createAdmission({ ...req.config, gitignore: walkResult.gitignore });
    const linkerWalk: LinkerWalk = {
      check: (path, sizeBytes) => linkerAdmission.check(path, 'file', sizeBytes),
      ignored: (path) => walkResult.gitignore.ignores(path, false),
      maxFileSizeBytes: req.config.maxFileSizeBytes ?? DEFAULT_MAX_FILE_SIZE_BYTES,
    };
    const configUnread = await unreadLinkerFiles(
      configTexts,
      (path) => lookLinkerFile(linkerProbe, path),
      linkerWalk,
    );
    await readExtendsTargets(
      configTexts,
      req.config.root,
      configUnread,
      new Set(walkResult.files.map((file) => file.path)),
      linkerProbe,
    );
    const tsProject = buildTsProject(configTexts, req.config.root, configUnread);
    warnings.push(...tsProjectWarnings(tsProject));
    // Schema version 15 (ND-17): each walked package.json is one manifest replace-file.
    const manifestFiles = walkResult.files.filter(
      (file) => isNpmManifest(file.path) || isPyprojectFile(file.path),
    );
    const packageScope = packageScopeOf(tsProject, pyprojectTexts);

    let extractedFiles: ExtractedFile[] = [];
    for (const entry of codeResults) {
      if (entry.result.kind === 'extracted') {
        extractedFiles.push(entry.result.file);
      }
    }
    // REAL (BMO-160 1a R7, R8): the tree's own damage, never CPython's text.
    const treeDamage = new Map<WorkspacePath, string>();
    for (const file of extractedFiles) {
      if (file.syntaxError !== undefined) treeDamage.set(file.path, file.syntaxError);
    }
    // REAL (PV1a): CPython judges the Python files before anything reads them.
    let validity: PythonValidityReport = { state: 'off', releases: [] };
    if (locatePython !== undefined) {
      const toJudge = extractedFiles.flatMap((file) => {
        const bytes = pythonBytes.get(file.path);
        return bytes === undefined ? [] : [{ file, bytes }];
      });
      const validator = createValidator(locatePython);
      try {
        const judged = await validateFiles(validator, pythonTargets, toJudge);
        const byFile = new Map(judged.files.map((file) => [file.path, file]));
        for (const [i, entry] of codeResults.entries()) {
          const file = byFile.get(entry.file.path);
          if (file !== undefined && entry.result.kind === 'extracted') {
            codeResults[i] = { file: entry.file, result: { ...entry.result, file } };
          }
        }
        extractedFiles = extractedFiles.map((file) => byFile.get(file.path) ?? file);
        warnings.push(...judged.warnings);
        validity = judged.report;
      } finally {
        validator.dispose();
        pythonBytes.clear();
      }
    }
    const sourceRoots: SourceRootsSetting = req.config.resolve?.python?.sourceRoots ?? 'auto';
    let indexLinks = createLinks;
    checkerRecord = { state: 'off' };
    withoutChecker.clear();
    tsCheckerRecord = { state: 'off' };
    withoutTsChecker.clear();
    const checkerSwitch = req.config.resolve?.python?.basedpyright;
    if (checkerSwitch === 'auto' || checkerSwitch === 'fill') {
      const location = locateChecker();
      if (location.kind === 'unavailable') {
        checkerRecord = { state: 'unavailable', reason: location.reason };
        warnings.push(
          `basedpyright unavailable: ${location.reason}; Python resolves with python-path`,
        );
      } else {
        checkerRecord = { state: 'on', withoutChecker: [] };
        const budget = {
          perSiteMs: req.config.resolve?.perSiteMs ?? 250,
          perFileMs: req.config.resolve?.perFileMs ?? 900,
          warmupMs: 4000,
        };
        indexLinks =
          checkerSwitch === 'fill'
            ? (options) => [
                ...createLinks(options),
                fillAdapter(
                  createChecker({ command: location.command, host: processHost, budget }),
                ),
              ]
            : (options) => [
                createChecker({ command: location.command, host: processHost, budget }),
                ...createLinks(options),
              ];
      }
    }
    if (ts?.kind === 'unavailable') {
      tsCheckerRecord = { state: 'unavailable', reason: ts.reason };
      warnings.push(`typescript unavailable: ${ts.reason}; TypeScript resolves with ts-path`);
    } else if (ts !== undefined) {
      tsCheckerRecord = { state: 'on', withoutChecker: [] };
      const before = indexLinks;
      indexLinks = (options) => [...before(options), fillAdapter(ts.link)];
    }
    const pass = await runResolvePass(extractedFiles, {
      rootPath: req.config.root,
      sourceRoots,
      projects: { now: pyprojectTexts },
      tsProject,
      createLinks: indexLinks,
      ambient,
    });
    if (pass.kind === 'failed') {
      warnings.push(`resolve pass failed: ${pass.message}`);
    } else if (pass.summary.report.degradedBatches > 0 || pass.summary.timedOutSites > 0) {
      warnings.push(
        `resolve: ${String(pass.summary.report.degradedBatches)} degraded batch(es), ${String(pass.summary.timedOutSites)} timed-out site(s)` +
          (pass.summary.report.degradedBatches > 0
            ? '; resolution-health fails until an index resolves them in budget'
            : ''),
      );
    }

    // BMO-186: asked once, before the run's first write, only when a file is covered (every code
    // result is a covered file's, so with none no replace-file is written and '' is never used),
    // or (BMO-188) when a kept FILE becomes an error FILE: each branch below asks it.
    let build = '';
    const fileCounts = new Map<WorkspacePath, { readonly nodes: number; readonly edges: number }>();
    const heldCode = new Map<WorkspacePath, readonly string[]>();
    let nodesWritten = 0;
    let edgesWritten = 0;

    async function writeCodeTier(
      write: (op: WriteOp) => Promise<WriteReceipt>,
      deletes: readonly WorkspacePath[],
      trackHeld: Map<WorkspacePath, readonly string[]> | undefined,
      keptErrors: readonly KeptError[],
    ): Promise<number | undefined> {
      const appliedReplaces: { readonly file: WorkspacePath; readonly ids: readonly string[] }[] =
        [];
      let lastCodeSeq: number | undefined;
      /* oxlint-disable no-await-in-loop */
      for (const entry of codeResults) {
        if (entry.result.kind === 'failed') {
          const failedSeq = memory.nextWriteSeq();
          const failedReceipt = await write(
            errorFileOp(
              entry.file.path,
              entry.file.revision_id,
              failedSeq,
              errorReason(entry.result.code, entry.result.message),
              build,
            ),
          );
          lastCodeSeq = failedSeq;
          nodesWritten += failedReceipt.nodesWritten;
          edgesWritten += failedReceipt.edgesWritten;
          fileCounts.set(entry.file.path, { nodes: 0, edges: 0 });
          if (failedReceipt.applied) appliedReplaces.push({ file: entry.file.path, ids: [] });
          continue;
        }
        if (entry.result.kind !== 'extracted') continue;
        const resolved: ResolvedFile | undefined =
          pass.kind === 'resolved' ? pass.files.get(entry.file.path) : undefined;
        const seq = memory.nextWriteSeq();
        const sourced = attachSourceFile(
          toWriteOp(resolved?.file ?? entry.result.file, resolved?.resolved ?? [], seq, build),
        );
        const { attached } = sourced;
        const op = attachPackageImports(sourced.op, packageScope);
        if (!attached) {
          warnings.push(`code tier: ${entry.file.path}: no MODULE, so no SOURCE_FILE edge`);
        }
        const receipt = await write(op);
        lastCodeSeq = seq;
        nodesWritten += receipt.nodesWritten;
        edgesWritten += receipt.edgesWritten;
        fileCounts.set(entry.file.path, {
          nodes: entry.result.file.nodes.length,
          edges: op.edges.length,
        });
        if (receipt.applied) {
          appliedReplaces.push({
            file: entry.file.path,
            ids: entry.result.file.nodes.map((node) => node.id),
          });
        }
      }
      for (const file of manifestFiles) {
        const manifestSeq = memory.nextWriteSeq();
        const manifestOp = isNpmManifest(file.path)
          ? npmManifestOp(
              file.path,
              file.revision_id,
              configTexts.get(file.path),
              tsProject.packageJsons.get(file.parent === '.' ? '' : file.parent),
              manifestSeq,
              build,
            )
          : pypiManifestOp(
              file.path,
              file.revision_id,
              pyprojectTexts.get(file.path),
              manifestSeq,
              build,
            );
        const manifestReceipt = await write(manifestOp);
        lastCodeSeq = manifestSeq;
        nodesWritten += manifestReceipt.nodesWritten;
        edgesWritten += manifestReceipt.edgesWritten;
        if (manifestReceipt.applied) {
          appliedReplaces.push({ file: file.path, ids: [manifestOp.nodes[0]?.key ?? ''] });
        }
      }
      for (const kept of keptErrors) {
        const keptSeq = memory.nextWriteSeq();
        const keptReceipt = await write(
          errorFileOp(kept.path, kept.revision, keptSeq, `unreadable: ${kept.reason}`, build),
        );
        lastCodeSeq = keptSeq;
        nodesWritten += keptReceipt.nodesWritten;
        edgesWritten += keptReceipt.edgesWritten;
        if (keptReceipt.applied) appliedReplaces.push({ file: kept.path, ids: [] });
      }
      for (const file of deletes) {
        const seq = memory.nextWriteSeq();
        const receipt = await write({ kind: 'delete-file', file, seq });
        lastCodeSeq = seq;
        nodesWritten += receipt.nodesWritten;
        edgesWritten += receipt.edgesWritten;
      }
      /* oxlint-enable no-await-in-loop */
      if (trackHeld !== undefined) {
        for (const file of deletes) {
          trackHeld.delete(file);
        }
        for (const { file, ids } of appliedReplaces) {
          if (ids.length > 0) {
            trackHeld.set(file, ids);
          } else {
            trackHeld.delete(file);
          }
        }
      }
      return lastCodeSeq;
    }

    if (req.session === null) {
      build = codeResults.length > 0 || manifestFiles.length > 0 ? await runExtractBuild() : '';
      const op = toMergeFilesystemOp(filesystemTier(walkResult));
      const nullStore = createNullGraphStore();
      await nullStore.open();
      try {
        const receipt = await nullStore.write(op);
        nodesWritten += receipt.nodesWritten;
        edgesWritten += receipt.edgesWritten;
        await writeCodeTier((nextOp) => nullStore.write(nextOp), [], undefined, []);
      } finally {
        await nullStore.close();
      }
    } else {
      const payload = await memory.readAll();
      const held = falkorWrite;
      const storedStates =
        held === undefined ? [] : await readFalkor(held, () => held.opened.store.fileStates());
      const storedDirectories =
        held === undefined
          ? []
          : await readFalkor(held, () => held.opened.store.nodeKeys('DIRECTORY'));
      const storedCode = new Set<string>(
        storedStates.filter((state) => state.nodeCount > 0).map((state) => state.file),
      );
      const removals = stalePaths(payload, walkResult, {
        files: storedStates.map((state) => state.file),
        directories: storedDirectories,
      }).filter((path) => coveringOf(path) === undefined);
      const storedRevisions = new Map<WorkspacePath, string>();
      const storedDirectoryPaths = new Set<WorkspacePath>();
      for (const node of payload.nodes) {
        const path = node.data?.['path'];
        if (typeof path !== 'string' || !isWorkspacePath(path)) continue;
        if (node.type === 'FILE') {
          const revision = node.data?.['revision_id'];
          if (typeof revision === 'string' && revision !== '') storedRevisions.set(path, revision);
        } else if (node.type === 'DIRECTORY') {
          storedDirectoryPaths.add(path);
        }
      }
      for (const state of storedStates) {
        if (state.revision_id !== '') storedRevisions.set(state.file, state.revision_id);
      }
      for (const path of storedDirectories) {
        if (isWorkspacePath(path)) storedDirectoryPaths.add(path);
      }
      const walkedFilePaths = new Set<string>(walkResult.files.map((file) => file.path));
      const walkedDirectoryPaths = new Set<string>(walkResult.directories.map((dir) => dir.path));
      const keptFiles: TierFile[] = [];
      const keptErrors: KeptError[] = [];
      for (const path of [...storedRevisions.keys()].toSorted(byCodeUnit)) {
        const covering = coveringOf(path);
        const revision = storedRevisions.get(path);
        if (covering === undefined || revision === undefined || walkedFilePaths.has(path)) continue;
        const language = languageOf(path) ?? null;
        const parent = parentOf(path);
        if (parent === undefined) continue;
        keptFiles.push({ path, parent, language, revision_id: revision });
        if (language !== null && codeTier.covers(language)) {
          keptErrors.push({ path, revision, reason: covering.reason });
        }
      }
      const keptDirectories: WalkedDirectory[] = [];
      for (const path of [...storedDirectoryPaths].toSorted(byCodeUnit)) {
        if (path === WORKSPACE_ROOT || walkedDirectoryPaths.has(path)) continue;
        const covering = coveringOf(path);
        if (covering === undefined || covering.entry !== 'directory') continue;
        const parent = parentOf(path);
        if (parent === undefined) continue;
        keptDirectories.push({ path, parent, unreadable: covering.reason });
      }
      if (codeResults.length > 0 || keptErrors.length > 0 || manifestFiles.length > 0) {
        build = await runExtractBuild();
      }
      const tier = filesystemTier({
        files: [...walkResult.files, ...keptFiles],
        directories: [...walkResult.directories, ...keptDirectories],
      });
      const op = toMergeFilesystemOp(tier, removals);
      const receipt = await writeAll(op);
      nodesWritten += receipt.nodesWritten;
      edgesWritten += receipt.edgesWritten;
      for (const [file, ids] of heldCodeFromPayload(payload)) {
        heldCode.set(file, ids);
      }
      const deletes = removals.filter((file) => heldCode.has(file) || storedCode.has(file));
      const lastCodeSeq = await writeCodeTier(writeAll, deletes, heldCode, keptErrors);
      recordResolve(pass, lastCodeSeq ?? resolveRecord?.throughSeq ?? -1);
    }

    if (walk.filesIndexed === 0) {
      warnings.push(`no files indexed under ${req.config.root}`);
    }

    onProgress({ phase: 'written', filesTotal: walkResult.files.length });

    const syntaxErrors = new Map<WorkspacePath, string>();
    for (const file of extractedFiles) {
      if (file.syntaxError !== undefined) syntaxErrors.set(file.path, file.syntaxError);
    }
    const errorReasons = new Map<WorkspacePath, string>();
    for (const entry of codeResults) {
      if (entry.result.kind === 'failed')
        errorReasons.set(entry.file.path, errorReason(entry.result.code, entry.result.message));
    }
    const files: IndexedFile[] = walkResult.files
      .filter((f) => f.language !== null)
      .map((f) => {
        const counts = fileCounts.get(f.path);
        const syntaxError = syntaxErrors.get(f.path);
        const failedReason = errorReasons.get(f.path);
        return {
          path: f.path,
          revision_id: f.revision_id,
          nodes: counts?.nodes ?? 0,
          edges: counts?.edges ?? 0,
          ...(syntaxError !== undefined ? { syntaxError } : {}),
          ...(failedReason !== undefined ? { errorReason: failedReason } : {}),
        };
      })
      .toSorted((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

    const heldFiles = new Map<WorkspacePath, HeldFile>();
    if (req.session !== null) {
      for (const file of extractedFiles) {
        heldFiles.set(file.path, compactFile(file));
      }
    }

    return {
      report: {
        root: req.config.root,
        walk,
        files,
        nodesWritten,
        edgesWritten,
        durationMs: performance.now() - start,
        dryRun: req.session === null,
        interrupted: false,
        warnings,
        // REAL: the FalkorDB endpoint the session wrote; the memory store dials none.
        target: req.session !== null ? (falkorSessions.get(req.session)?.target ?? null) : null,
        consumers: req.session === null ? [] : writtenIds(),
        // REAL (BMO-160 1a R2, R3, R7, R8)
        // REAL (PV1a): validity is the judging's report (EngineDeps.locatePython).
        python: {
          ...pythonReport(walkResult.files, pythonTargets, extractedFiles, treeDamage),
          validity,
        },
        unreadable,
      },
      walk: walkResult,
      // REAL
      heldCode,
      reportedFailures,
      heldFiles,
      resolved: pass.kind === 'resolved' ? pass.batches : new Map(),
      reads: pass.kind === 'resolved' ? pass.reads : undefined,
      configTexts,
      // REAL (sprint W1, round two): unreadLinkerFiles' result.
      configUnread,
      // REAL (schema version 15, ND-17, U5b)
      pyprojectTexts,
      // REAL (BMO-237, decision 428)
      ambient,
      ambientRevisions,
      // REAL (PV1a)
      pythonTargets,
    };
  }

  return {
    identity: {
      name: '@cpg/engine',
      version: config.version,
      languages: registry.ids(),
    },

    async connect(
      target: StoreTarget,
      opts: { readonly readOnly: boolean },
    ): Promise<EngineSession> {
      // REAL. consumers.store 'falkor': FalkorDB opens first (the call most likely to fail, so a
      // refusal opens no sink); a write session composes it into the sinks writeAll writes, after
      // memory (U5.1.2); a read session opens it read-only (no key created, I-17) for read().
      let falkor: FalkorSession | undefined;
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
              : { readOnly: false, bootstrapOptions: { tiers: tierCfg ? ['cfg'] : [] } },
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
      const watching = runWatch(
        {
          runIndex,
          write: writeAll,
          languageOf,
          codeTier,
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
              ...(cascade !== undefined ? { cascade } : {}),
              ...(extra?.stale !== undefined ? { stale: extra.stale } : {}),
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
      return verifyStore(source, verifyConfig, languageOf, resolveRecord, extractBuild);
    },

    async inspect(session: EngineSession, _config: IndexConfig): Promise<GraphPayload> {
      // REAL for a memory session: the built-in memory store whole (MemoryStore.readAll).
      // REAL (sprint 81, controller decision 198b): a session falkorSessions holds reads its
      // FalkorStore whole (FalkorStore.readAll), failures classified by storeFailure.
      const falkor = falkorSessions.get(session);
      if (falkor !== undefined) {
        return readFalkor(falkor, () => falkor.opened.store.readAll());
      }
      return memory.readAll();
    },

    async inspectShared(session: EngineSession, _config: IndexConfig): Promise<GraphPayload> {
      // REAL: inspect without the copy for a memory session (MemoryStore.readShared); a falkor
      // session's readAll is already fresh per call.
      const falkor = falkorSessions.get(session);
      if (falkor !== undefined) {
        return readFalkor(falkor, () => falkor.opened.store.readAll());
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
