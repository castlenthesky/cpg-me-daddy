// The CpgEngine port (C-CLI): the one surface a front door sees. C-CLI Q1 puts the contract types in
// @cpg/engine's public surface. Types only. Every C-CLI member is typed: identity, connect, index,
// watch, verify, inspect, schema, and (U5.2.1) read and doctor.

import type {
  CheckResult,
  CheckState,
  GraphDelta,
  GraphPayload,
  SchemaDocInput,
  WorkspacePath,
} from '@cpg/model';
import type { FloorForm, PythonFloor } from '@cpg/extract';
import type { NormalizedChange } from '@cpg/watch';
import type { AnalyzeConfig } from './analyze/types';
import type { PythonRelease, PythonTarget } from './python-versions';
import type { UnreadablePath } from './walker/walker';

export interface StoreTarget {
  readonly host: string;
  readonly port: number;
  readonly graph: string;
}

export interface EngineSession {
  readonly target: StoreTarget;
  close(): Promise<void>;
}

/** C-CLI: the five config layers. The index in CONFIG_PRECEDENCE is the rank (0 wins). */
export type ConfigLayer = 'flag' | 'env' | 'file' | 'manifest' | 'default';

/** One resolved value with the layer and source it came from (C-CLI I-25). */
export interface Provenanced<T> {
  readonly value: T;
  readonly layer: ConfigLayer;
  /** The flag as typed (`--host`), the env var name, the file's absolute path, `cwd` or `built-in`. */
  readonly source: string;
}

/**
 * One provenance per leaf of `T` (controller decision 157b). A nested object maps through; a
 * string, number or boolean is a `Provenanced`. AnalyzeConfig's leaves are its switches, severities
 * and thresholds, so a partial override merges per leaf.
 */
type ProvenancedLeaves<T> = {
  readonly [K in keyof T]: T[K] extends string | number | boolean
    ? Provenanced<T[K]>
    : ProvenancedLeaves<T[K]>;
};

/** One input to resolveConfig. `values` is keyed by ResolvedConfig key path (`store.port`). */
export interface ConfigLayerInput {
  readonly layer: ConfigLayer;
  readonly source: string;
  /** An undefined value is unset: the key falls through to the next layer. */
  readonly values: Readonly<Record<string, unknown>>;
}

export interface ConsumerSwitches {
  readonly inspect: boolean;
  readonly store: 'memory' | 'falkor';
  readonly vscode: boolean;
}

/** C-CLI ResolvedConfig: every key carries its value, layer and source. */
export interface ResolvedConfig {
  readonly root: Provenanced<string>;
  readonly include: Provenanced<readonly string[]>;
  readonly exclude: Provenanced<readonly string[]>;
  readonly maxFileSizeBytes: Provenanced<number>;
  /**
   * The optional extraction tiers (controller decisions 231 and 256): `cfg` is the statement tier,
   * cpg.config.yaml's `tiers.cfg`, default true. Off, every file is the tiers-on file minus the tier.
   */
  readonly tiers: { readonly cfg: Provenanced<boolean> };
  /** One provenance per switch (owner decision 1A): `--inspect` over a file's `store` keeps both. */
  readonly consumers: {
    readonly inspect: Provenanced<boolean>;
    readonly store: Provenanced<'memory' | 'falkor'>;
    readonly vscode: Provenanced<boolean>;
  };
  readonly store: {
    readonly host: Provenanced<string>;
    readonly port: Provenanced<number>;
    readonly graph: Provenanced<string>;
    readonly mode: Provenanced<'remote' | 'docker'>;
  };
  readonly queryTimeoutMs: Provenanced<number>;
  readonly resolve: {
    /**
     * The resolver's per-file budget in ms, default 900 (owner decision 3B); the resolve pass that
     * ships reads none of the budgets yet (U8).
     */
    readonly perFileMs: Provenanced<number>;
    readonly perSiteMs: Provenanced<number>;
    readonly python: {
      /**
       * Python-path's extra roots for absolute imports (controller decision 131): `'auto'` (every
       * directory named `src` outside excluded dirs that directly holds a package or module), or a
       * list of root-relative directories in search order.
       */
      readonly sourceRoots: Provenanced<'auto' | readonly string[]>;
      /**
       * The basedpyright checker (sprint 91a, controller decision 301): `'off'` (default) or `'auto'`,
       * first in an index pass's chain when the server is found; `'fill'` (BMO-161, decision 323),
       * last in that chain, asked only for the sites the shipped links leave open.
       */
      readonly basedpyright: Provenanced<'off' | 'auto' | 'fill'>;
    };
    readonly typescript: {
      /**
       * The TypeScript checker (U9.1.3, controller decision 542): `'off'` (default) or `'fill'`, last
       * in an index pass's chain when a TypeScript is found, asked only for the sites the shipped
       * links leave open in .ts, .tsx, .mts and .cts files.
       */
      readonly checker: Provenanced<'off' | 'fill'>;
    };
  };
  /**
   * BMO-160 1a R1: cpg.config.yaml's `python.requires_python`. `'auto'` (default): each Python file's
   * range comes from its governing pyproject.toml. Any other value is a `requires-python` specifier
   * that `releasesOf` reads as a range with at least one release; it overrides every pyproject.
   */
  readonly python: { readonly requiresPython: Provenanced<string> };
  readonly watch: {
    readonly trailingMs: Provenanced<number>;
    readonly ceilingMs: Provenanced<number>;
    readonly bulkThresholdFiles: Provenanced<number>;
    /** The drift crawl's interval (controller decision 78): default 300000; 0 turns it off. */
    readonly rescanIntervalMs: Provenanced<number>;
    /** The per-save cascade budget in ms: default 1000; 0 marks every cascade file stale (decision 264). */
    readonly cascadeBudgetMs: Provenanced<number>;
  };
  /**
   * `cpg analyze`'s rules (controller decision 157b). Each leaf carries its own provenance, so a
   * layer's partial override merges onto the defaults per switch and threshold.
   */
  readonly analyze: ProvenancedLeaves<AnalyzeConfig>;
}

type Unprovenanced<T> =
  T extends Provenanced<infer V> ? V : { readonly [K in keyof T]: Unprovenanced<T[K]> };

/** ResolvedConfig without provenance: the one object a front door hands the engine (U2c.1). */
export type CpgConfigInput = Unprovenanced<ResolvedConfig>;

/** The walk scope of one index run. A front door passes its CpgConfigInput, which satisfies it. */
export interface IndexConfig {
  /** Absolute path to the workspace root. */
  readonly root: string;
  readonly include?: readonly string[];
  readonly exclude?: readonly string[];
  readonly maxFileSizeBytes?: number;
  /**
   * The resolve pass's settings, CpgConfigInput's `resolve` (a front door passes that, which
   * satisfies this). The pass reads `python.sourceRoots` alone (controller decision 131; `'auto'`
   * when absent); the budgets wait for a backend that has one (U8).
   */
  readonly resolve?: {
    readonly perFileMs?: number;
    readonly perSiteMs?: number;
    readonly python?: {
      readonly sourceRoots?: 'auto' | readonly string[];
      /**
       * Sprint 91a (decision 301): `'auto'` puts the checker first in index passes when found;
       * BMO-161 (decision 323): `'fill'` puts it last, after the shipped links.
       */
      readonly basedpyright?: 'off' | 'auto' | 'fill';
    };
    /** U9.1.3 (decision 542): `'fill'` puts the TypeScript checker last in index passes when found. */
    readonly typescript?: { readonly checker?: 'off' | 'fill' };
  };
  /**
   * BMO-160 1a R1: the config key `python.requires_python` when it is not `'auto'`: the specifier
   * every Python file's range comes from (`buildPythonTargets`' override). Undefined means auto. A
   * front door sets it from CpgConfigInput's `python.requiresPython`.
   */
  readonly pythonRequiresPython?: string;
}

export interface IndexedFile {
  readonly path: WorkspacePath;
  /** Lowercase hex sha256 of the raw bytes (C-CLI spells it sha256:<hex>; stop-list #9). */
  readonly revision_id: string;
  /** Code-tier nodes the file owns (its NodeElements), not its FILE node or a SYMBOL; 0 when none. */
  readonly nodes: number;
  /** The edge rows of the file's replace-file, SOURCE_FILE included (stop-list 16); 0 when none. */
  readonly edges: number;
  /**
   * The file's FILE.syntax_error (L5f, decisions 327 and 328b; BMO-191, decision 348d Q3): the first
   * damage in its parse tree, `<line>:<column> <kind>`, or, for a Python file the engine judged,
   * `fileSyntaxError` of that and CPython's judgement (kinds `rejected` and `unchecked`); present
   * exactly when that has one. A file the code tier failed has none.
   */
  readonly syntaxError?: string;
  /**
   * BMO-176 (controller decision 340, C2 Q3): the error_reason the index wrote on this file's error
   * FILE (decision 258: `errorReason(code, message)`, e.g. `timeout: the tsx parse passed its 1000 ms
   * budget`); present exactly when the code tier did not extract the file. Such a file has no
   * syntaxError.
   */
  readonly errorReason?: string;
}

export interface IndexRequest {
  readonly config: IndexConfig;
  /** null iff --dry-run: the engine writes to its own NullGraphStore. */
  readonly session: EngineSession | null;
  /** v1 is not resumable: must be null. */
  readonly resumeFrom: readonly IndexedFile[] | null;
}

/**
 * I-20: `filesSeen === filesIndexed + filesExcluded + filesUnsupported + filesTooLarge + filesFailed`.
 * BMO-188: a file deleted between its directory's listing and its read is not seen; an admitted file
 * the walk could not read is `filesFailed` and is named in `IndexReport.unreadable`.
 */
export interface IndexWalk {
  readonly filesSeen: number;
  readonly filesIndexed: number;
  readonly filesExcluded: number;
  readonly filesUnsupported: number;
  readonly filesTooLarge: number;
  readonly filesFailed: number;
}

export interface IndexReport {
  /** The absolute root that was walked. */
  readonly root: string;
  readonly walk: IndexWalk;
  /** The indexed files (a language claims them), sorted by path in UTF-16 code-unit order. */
  readonly files: readonly IndexedFile[];
  readonly nodesWritten: number;
  readonly edgesWritten: number;
  readonly durationMs: number;
  readonly dryRun: boolean;
  /** The signal fired before the write: nothing was written and `files` is empty. */
  readonly interrupted: boolean;
  readonly warnings: readonly string[];
  /** The FalkorDB endpoint and graph the session wrote; null under --dry-run and for memory alone. */
  readonly target: StoreTarget | null;
  /** The ids of the sinks this run wrote through (P-A); empty under --dry-run. */
  readonly consumers: readonly string[];
  /**
   * BMO-160 1a R3, R7, R8: the Python target ranges of the run, the files that use newer syntax
   * than their range's first release, and the damaged files whose floor is unknown. Always present;
   * all three lists empty when no Python file was indexed and for an interrupted run.
   */
  readonly python: IndexPythonReport;
  /**
   * BMO-188 (controller decisions 348b, 348c): every path the walk could not read (WalkResult's
   * `unreadable`), sorted by path in UTF-16 code-unit order; empty when it read them all, and for an
   * interrupted run too it is the walk's. Nothing the store held at or under one of them was removed.
   */
  readonly unreadable: readonly UnreadablePath[];
}

/** IndexReport.python (BMO-160 1a R3). */
export interface IndexPythonReport {
  /**
   * One entry per distinct target (buildPythonTargets' PythonTarget object) that governs at least one
   * indexed file of language `python`. Order: source `'config'` first, then pyproject paths in UTF-16
   * code-unit order, then `'default'` last.
   */
  readonly targets: readonly PythonTargetReport[];
  /**
   * R7: one entry per indexed Python file whose floor is after its target's first release, by path.
   * R8: a file that carries a syntaxError is never listed here, whatever its pythonFloor says.
   */
  readonly newerSyntax: readonly NewerSyntax[];
  /**
   * R8 (decision 336c): one entry per indexed Python file that carries a syntaxError (L5f), in path
   * order, whether or not the file shows any form. Its floor is unknown: the damage may hide a form.
   */
  readonly floorUnknown: readonly FloorUnknown[];
  /**
   * BMO-191 (PV1a, decision 348d Q4): CPython's judgement of the run's Python files. R7 and R8 read
   * the extraction's own syntaxError (the tree's damage), never the FILE's CPython text.
   */
  readonly validity: PythonValidityReport;
}

/** IndexPythonReport.validity (BMO-191, PV1a). */
export interface PythonValidityReport {
  /**
   * `off`: the engine was built with no `EngineDeps.locatePython`, so no file was judged and
   * `releases` is empty (every host that builds an engine passes one: the CLI, cpg-mcp and the VS Code
   * engine worker). `on` otherwise, an interrupted run included.
   */
  readonly state: 'on' | 'off';
  /** One row per release asked about at least one file, oldest first; empty when interrupted. */
  readonly releases: readonly ReleaseValidity[];
}

/** One release of PythonValidityReport (python-validity.ts, summarizeValidity). */
export interface ReleaseValidity {
  readonly release: PythonRelease;
  /** The interpreter `locatePython` found, or null when it found none. */
  readonly interpreter: string | null;
  /** Why files could not be judged at this release (summarizeValidity), or null. */
  readonly reason: string | null;
  /** Files CPython judged at this release (accepted or rejected). */
  readonly judged: number;
  /** Files asked about at this release that it could not judge. */
  readonly notJudged: number;
  /**
   * Files whose judgement is unchecked at this release (python-validity.ts Judgement), a file whose
   * FILE.syntax_error is its tree's damage included.
   */
  readonly unchecked: number;
}

/** BMO-160 1a R8: a damaged Python file, whose syntax floor the index cannot know. */
export interface FloorUnknown {
  readonly path: WorkspacePath;
  /** The `<line>:<column>` part of the file's syntaxError, its kind dropped. */
  readonly damagedAt: string;
}

/** One target of IndexPythonReport: the PythonTarget's fields, and `files` it governs. */
export interface PythonTargetReport {
  readonly source: PythonTarget['source'];
  readonly releases: readonly PythonRelease[];
  readonly note: string | null;
  /** The indexed files of language `python` the target governs (at least 1). */
  readonly files: number;
}

/**
 * BMO-160 1a R7: an indexed Python file whose ExtractedFile.pythonFloor release is after its target's
 * first release (a floor inside the range but above its first release counts).
 */
export interface NewerSyntax {
  readonly path: WorkspacePath;
  /** The file's pythonFloor.release. */
  readonly floor: PythonFloor['release'];
  /** The file's pythonFloor.form. */
  readonly form: FloorForm;
  /** The file's pythonFloor.at, `<line>:<column>`. */
  readonly at: string;
  /** The target's first release. */
  readonly lowest: PythonRelease;
}

export interface IndexProgress {
  readonly phase: 'walked' | 'written';
  /** Files the walk emitted. */
  readonly filesTotal: number;
}

// The check vocabulary lives in @cpg/model, shared with C-EXT's VerificationReport (controller
// decision 13); re-exported so C-CLI's types stay on this surface (Q1).
export type { CheckResult, CheckState, VerifyCheckId } from '@cpg/model';

export interface VerifyReport {
  /** The worst state of `checks`. */
  readonly state: CheckState;
  /** All six, once each, in enum order. */
  readonly checks: readonly CheckResult[];
  /** The store this run read (P-A). */
  readonly consumers: readonly string[];
  readonly durationMs: number;
}

/** The walk scope verify reconciles against, plus `--strict`. */
export interface VerifyConfig extends IndexConfig {
  /** Promote every `unavailable` check to `fail`. */
  readonly strict?: boolean;
}

/**
 * A command to crawl now (controller decision 79), which a front door fires: SIGHUP in the CLI,
 * `cpg.rescan` in VS Code. `subscribe` returns the call that removes `listener`.
 */
export interface RescanTrigger {
  subscribe(listener: () => void): () => void;
}

/**
 * CpgEngine.watch's request (controller decision 59): the walk scope plus the debounce window. A
 * session is required: there is no dry-run watch.
 */
export interface WatchRequest {
  readonly config: IndexConfig & {
    /** Default 100 (C-WATCH budget_boundary.T1_T2). */
    readonly trailingMs?: number;
    /** Default 500 (C-WATCH budget_boundary.T1_T2). */
    readonly ceilingMs?: number;
    /**
     * The drift crawl's interval in ms (decision 78): a rescan this long after the watch started
     * and after each rescan ended. 0 or absent: none (the config default, 300000, is the front
     * door's to pass).
     */
    readonly rescanIntervalMs?: number;
    /**
     * U7.1.1 part 2 (controller decision 264): the per-save cascade budget in ms, counted from the
     * batch's `clock.settledAt` (T2): a save's resolve pass starts no cascade file once the clock
     * reads at least settledAt + this, and marks the rest stale for the drain. Absent: 1000 (the
     * config default too, `watch.cascadeBudgetMs`, the front door's to pass). 0: every cascade file
     * goes stale. A non-negative safe integer.
     */
    readonly cascadeBudgetMs?: number;
  };
  readonly session: EngineSession;
  /** Subscribed once the watch has started, unsubscribed when it stops (decision 79). */
  readonly rescan?: RescanTrigger;
}

/**
 * The C-CLI CliError kinds a watch reports, a subset of C-CLI's CliError union. `workspace` is a
 * WatchError (root-missing, a fatal backend error): `path` is the error's path, else the root, and
 * `message` starts with its code. `engine-rejected` is any other failure (the index, a sink's last
 * rejection of the initial batch, a probe that throws there), with the error's message.
 */
export type WatchFailure =
  | { readonly kind: 'workspace'; readonly path: string; readonly message: string }
  | { readonly kind: 'engine-rejected'; readonly message: string };

/**
 * The three intervals of C-WATCH budget_boundary, in ms. `t0_t1` is always null: T0 is outside our
 * code, and the benchmark measures it from outside (C-CLI amended, decision 63).
 */
export interface WatchLatency {
  readonly t0_t1: number | null;
  /** settledAt - firstEventAt: the debounce window. */
  readonly t1_t2: number;
  /** When every sink's write resolved, minus settledAt: the pipeline. */
  readonly t2_t3: number;
  /** t1_t2 + t2_t3. */
  readonly total: number;
}

/**
 * One event of CpgEngine.watch (C-CLI). `seq` is dense from 0 across every kind and `closed` is
 * always last (I-23); `at` is the engine's injected `now()` when the event is emitted (I-30).
 */
export type WatchEvent =
  | {
      readonly kind: 'ready';
      readonly seq: number;
      readonly at: number;
      /** The absolute root being watched: the request's `config.root`. */
      readonly root: string;
      /** The IndexReport of the index the watch started with. */
      readonly report: IndexReport;
      /**
       * The graph seq (controller decision 82): 0. A host stamps the snapshot it reads after ready
       * with it, and the first batch's first delta is 1.
       */
      readonly graphSeq: number;
    }
  | {
      readonly kind: 'batch';
      readonly seq: number;
      readonly at: number;
      /**
       * The session batch's cause: a settled window, or a rescan (decision 80). `'cascade'` (U7.1.1
       * part 2, controller decision 264): no session batch, but the cascade writes of the batch just
       * before it (its rewritten and its stale-marked files), or one step of the drain.
       */
      readonly cause: 'live' | 'rescan' | 'cascade';
      /**
       * A cascade event's alone (decision 264): the files it answers for, distinct, code-unit order.
       * After a batch, every path that batch extracted, deleted, failed (codeless) or changed as
       * configuration or as an ambient `.d.ts` (which has no FILE node); after a drain step, the union
       * of the origins its rewritten files were stale for. A cascade event's `changes` is `[]`.
       */
      readonly origins?: readonly WorkspacePath[];
      readonly changes: readonly NormalizedChange[];
      /**
       * Every write of the batch, summed (controller decision 102): its delete-files, its
       * merge-filesystem op and its replace-files, each the first sink's receipt (the built-in memory
       * store), as IndexReport counts them. Decision 264: a live or rescan batch's own writes; the
       * cascade writes (the dependents' and stale files' replace-files and the mark-stale) are its
       * cascade event's.
       */
      readonly write: {
        readonly nodesWritten: number;
        readonly edgesWritten: number;
        readonly statementCount: number;
      };
      readonly latencyMs: WatchLatency;
      /**
       * One per entry of `changes`, in that order (controller decision 81), each followed by that
       * change's code deltas (decision 102: one `producer: 'code'` delta per delete-file and
       * replace-file it wrote), all built from the ops this batch wrote, never from a read of the
       * store (C-EXT may_not). Each takes the next graph seq. Decision 264: a cascade event carries
       * the code deltas of the replace-files it rewrote, in write order (path order).
       */
      readonly deltas: readonly GraphDelta[];
      /** The graph seq after this batch: its last delta's (decision 82). */
      readonly graphSeq: number;
    }
  | {
      readonly kind: 'warning';
      readonly seq: number;
      readonly at: number;
      readonly message: string;
    }
  | {
      readonly kind: 'error';
      readonly seq: number;
      readonly at: number;
      readonly error: WatchFailure;
    }
  | {
      readonly kind: 'closed';
      readonly seq: number;
      readonly at: number;
      readonly reason: 'signal' | 'error' | 'eof';
    };

/**
 * CpgEngine.read's answer (C-CLI cpg.query.result). `columns` are the keys of the rows in first-seen
 * order (empty for no rows); `elapsedMs` is the client-observed wall time of the RO_QUERY.
 */
export interface QueryResult {
  readonly columns: readonly string[];
  readonly rows: readonly Readonly<Record<string, unknown>>[];
  readonly rowCount: number;
  readonly elapsedMs: number;
}

/**
 * Why a store-facing engine call failed, as the C-CLI CliError kinds a front door maps one to one
 * (I-18: the engine classifies; the CLI never string-matches a store error). `remedy` is what an
 * installed user can do about it, when the failure carries one (a ServerError's).
 */
export type EngineFailure =
  | {
      readonly kind: 'engine-unavailable';
      readonly endpoint: string;
      readonly message: string;
      readonly remedy?: string;
    }
  | {
      readonly kind: 'engine-timeout';
      readonly budgetMs: number;
      readonly elapsedMs: number;
      readonly message: string;
    }
  | { readonly kind: 'engine-rejected'; readonly message: string; readonly query?: string }
  /**
   * BMO-188 (controller decision 348c Q5): `index` could not list the workspace root, so it wrote
   * nothing. `path` is the root as given, `message` `workspace root cannot be read: <root>: <reason>`
   * (readPath's reason). The C-CLI CliError of the same kind, exit 1.
   */
  | { readonly kind: 'workspace'; readonly path: string; readonly message: string };

/**
 * cpg doctor's checks (U5.2.1), in report order. `parser` (sprint 82, controller decision 199c) was
 * `grammar-dir`, which looked for a grammar .wasm nothing loads since the native addon (BMO-154).
 */
export type DoctorCheckId =
  | 'node-version'
  | 'docker'
  | 'store-reachable'
  | 'graph-key'
  | 'schema-version'
  | 'parser';

export interface DoctorCheck {
  readonly id: DoctorCheckId;
  /** `unavailable`: the check could not run (a check before it failed, or nothing to probe). */
  readonly state: 'pass' | 'fail' | 'unavailable';
  readonly detail: string;
  /** Present on every `fail`: what an INSTALLED user runs or sets (never a repo-local script). */
  readonly remedy?: string;
}

/** C-CLI cpg.doctor.report: all six checks, once each, in DoctorCheckId order. */
export interface DoctorReport {
  readonly checks: readonly DoctorCheck[];
}

/** What only the front door can read (the engine reads no env): passed to doctor. */
export interface DoctorEnv {
  /** `process.versions.node`; undefined when the front door does not say (the check is unavailable). */
  readonly nodeVersion: string | undefined;
}

/** The part of CpgConfigInput cpg doctor reads; a front door passes its CpgConfigInput. */
export interface DoctorConfig {
  readonly store: CpgConfigInput['store'];
  readonly queryTimeoutMs: number;
}

export interface CpgEngine {
  readonly identity: {
    readonly name: string;
    readonly version: string;
    readonly languages: readonly string[];
  };
  connect(target: StoreTarget, opts: { readonly readOnly: boolean }): Promise<EngineSession>;
  index(
    req: IndexRequest,
    onProgress: (progress: IndexProgress) => void,
    signal: AbortSignal,
  ): Promise<IndexReport>;
  /**
   * Indexes as `index()` does, then watches the root and writes each settled batch of changes
   * through the same sinks until `signal` aborts or the watch fails (U4.2.1, decisions 59-63).
   * Every outcome is an event: it resolves after `closed` and never rejects.
   */
  watch(
    req: WatchRequest,
    onEvent: (event: WatchEvent) => void,
    signal: AbortSignal,
  ): Promise<void>;
  /** Read-only. `expected` must be null (C-CLI Q9: the live filesystem suffices). */
  verify(
    session: EngineSession,
    config: VerifyConfig,
    expected: IndexReport | null,
  ): Promise<VerifyReport>;
  /**
   * Read-only: the whole graph the session's store holds, as one payload (C-CLI; U2b.1 part 3b,
   * controller decision 20). `cpg index --inspect` sends it to the browser inspector. `config` is
   * the walk scope; the memory store holds one workspace, so it does not narrow the read.
   */
  inspect(session: EngineSession, config: IndexConfig): Promise<GraphPayload>;
  /**
   * What `inspect` reads, without the deep copy: for a memory session, fresh arrays of the store's
   * own node and edge objects (MemoryStore.readShared, controller decision 169). A reader that
   * changed one would change the store, so only a reader that changes nothing may take it (MCP's
   * per-generation index, analyze, a worker that posts it on). A FalkorDB session's read is fresh
   * per call, so there it is `inspect`. Optional: a host given an engine without it calls `inspect`.
   */
  inspectShared?(session: EngineSession, config: IndexConfig): Promise<GraphPayload>;
  /**
   * ALWAYS read-only (C-CLI, I-17): GRAPH.RO_QUERY of `cypher` on the session's FalkorDB graph, with
   * `timeoutMs` as its TIMEOUT. Rejects with an EngineError (`engineFailureOf`): engine-rejected for a
   * session without FalkorDB or a statement the server refuses (a write clause), engine-timeout past
   * the budget, engine-unavailable for a lost connection. `params` (sprint 90j, controller decision
   * 280), when given, are the query's Cypher parameters (`$name`), handed to FalkorStore.read as they
   * are; the driver sends them, never pasted into `cypher`. Omitted, FalkorStore.read gets undefined.
   */
  read(
    session: EngineSession,
    cypher: string,
    timeoutMs: number,
    params?: Readonly<Record<string, unknown>>,
  ): Promise<QueryResult>;
  /**
   * cpg doctor (U5.2.1): node version, docker, the store's reachability, the graph key, its
   * schema_version, the grammar directory. Opens nothing for writing; never rejects for a failed check.
   */
  doctor(config: DoctorConfig, env: DoctorEnv): Promise<DoctorReport>;
  /**
   * The graph schema (CPG_SCHEMA). C-CLI types it `unknown`; the port narrows it to the part the CLI
   * reads: `cpg schema --check` renders its doc region, and `--print` serialises the whole object.
   */
  schema(): SchemaDocInput;
}
