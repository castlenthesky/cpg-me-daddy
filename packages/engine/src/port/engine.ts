// The CpgEngine port (C-CLI), the engine itself: CpgEngine, `read`'s answer, and why a call failed.
// What builds it is ../engine.ts. Types only; see ../port.ts.

import type { GraphPayload, SchemaDocInput } from '@cpg/model';
import type { DoctorConfig, DoctorEnv, DoctorReport } from './doctor';
import type { IndexConfig, IndexProgress, IndexReport, IndexRequest } from './index-run';
import type { EngineSession, StoreTarget } from './session';
import type { VerifyConfig, VerifyReport } from './verify';
import type { WatchEvent, WatchRequest } from './watch';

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
  /** `notWhole` (sprint 15D): the graph was refused because no index has finished it; waiting may help. */
  | {
      readonly kind: 'engine-rejected';
      readonly message: string;
      readonly query?: string;
      readonly notWhole?: true;
    }
  /**
   * BMO-188 (controller decision 348c Q5): `index` could not list the workspace root, so it wrote
   * nothing. `path` is the root as given, `message` `workspace root cannot be read: <root>: <reason>`
   * (readPath's reason). The C-CLI CliError of the same kind, exit 1.
   */
  | { readonly kind: 'workspace'; readonly path: string; readonly message: string };

export interface CpgEngine {
  readonly identity: {
    readonly name: string;
    readonly version: string;
    readonly languages: readonly string[];
  };
  /**
   * `rebuild` (sprint 15D, `cpg index --rebuild`): the FalkorDB graph key is dropped and created again,
   * whatever it holds; engine-rejected with `readOnly` or without the falkor store. A graph that connect
   * creates or rebuilds is marked unfinished until `index` has written all of it: verify, inspect,
   * inspectShared and read refuse it until then (engine-rejected, `notWhole`), so a stopped index is never
   * read as a whole graph. An index whose graph another process drops or rebuilds meanwhile rejects the
   * same way and leaves the mark to that process.
   */
  connect(
    target: StoreTarget,
    opts: { readonly readOnly: boolean; readonly rebuild?: boolean },
  ): Promise<EngineSession>;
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
